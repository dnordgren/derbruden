#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TEAM_OWNERS } from './team-owners.js'
import { latestCompletedWeek } from './capture-rosters.mjs'
import { extractGames } from './generate-records.js'
import {
  computeWeekAvg,
  efficiencyOf,
  findManagerWinsAdded,
  optimalLineup,
  PERFECT_EPS,
  scoreTeamWeek,
  STARTER_SLOTS,
  starterSlotList,
  weekScoreOf,
} from './generate-sit-start.mjs'
import { API_BASE, applyEnvFile, espnAuthHeaders, fetchJson, seasonLeagueUrl } from './lib/espn.mjs'
import { writeJsonAtomic } from './lib/html.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const dataDir = path.join(root, 'static/data')
export const FIRST_SEASON = 2026
export const WEIGHTS = { perfect: 0.25, flip: 1, avoidable: -1, rosterPoints: 50, berth: 2, playoffWin: 1.5 }
const round = n => Math.round(n * 100) / 100
const playerId = id => Number.isInteger(id) && id !== 0 && id !== -1
const ownerOf = id => TEAM_OWNERS[id]?.owner

export function kickoffByWeek(data) {
  const starts = {}
  for (const team of data.settings?.proTeams ?? []) {
    for (const [week, games] of Object.entries(team.proGamesByScoringPeriod ?? {})) {
      for (const game of games) {
        if (game.startTimeTBD || !game.validForLocking || !Number.isFinite(game.date)) continue
        starts[week] = Math.min(starts[week] ?? Infinity, game.date)
      }
    }
  }
  return starts
}

export function ledgerMoves(waivers, trades, playerNames, season, draftDate, rosterNames = []) {
  const moves = []
  let unresolved = 0
  const byName = new Map()
  const remember = (name, id) => {
    if (name && playerId(id)) byName.set(name, !byName.has(name) || byName.get(name) === id ? id : null)
  }
  for (const [name, id] of rosterNames) remember(name, id)
  for (const [key, name] of Object.entries(playerNames.season === season ? playerNames.players : {})) {
    const [year, id] = key.split(':').map(Number)
    if (year !== season || !playerId(id)) continue
    remember(name, id)
  }
  for (const w of waivers.season === season ? waivers.moves : []) {
    if (w.status !== 'EXECUTED') continue
    const adds = w.addIds ?? w.adds.map(name => byName.get(name))
    const drops = w.dropIds ?? w.drops.map(name => byName.get(name))
    const date = Date.parse(w.date)
    if (!ownerOf(w.teamId) || !Number.isFinite(date) || !adds.concat(drops).every(playerId)) {
      unresolved++
      continue
    }
    // Drop-only moves don't earn credit but end the acquisition's stint.
    moves.push({ id: w.id, kind: 'waiver', date, teamId: w.teamId, adds, drops, inNames: w.adds, outNames: w.drops })
  }
  for (const t of trades.season === season ? trades.trades : []) {
    if (t.event !== 'TRADE_ACCEPT') continue
    const date = Date.parse(t.date)
    if (Number.isFinite(draftDate) && date < draftDate) continue
    const sides = t.teams?.map(side => ({
      ...side,
      assets:
        side.assets ??
        side.gives?.map(name => {
          const pick = /^Draft pick #(\d+)$/.exec(name)
          return pick ? { overallPickNumber: Number(pick[1]) } : { playerId: byName.get(name) }
        }),
    }))
    if (
      !Number.isFinite(date) ||
      t.unresolved ||
      sides?.length !== 2 ||
      sides.some(
        s =>
          !ownerOf(s.teamId) || !s.assets?.length || s.assets.some(a => !playerId(a.playerId) && !a.overallPickNumber)
      )
    ) {
      unresolved++
      continue
    }
    for (const [side, other] of [sides, [...sides].reverse()]) {
      const adds = other.assets.map(a => a.playerId).filter(playerId)
      const drops = side.assets.map(a => a.playerId).filter(playerId)
      if (!adds.length && !drops.length) continue
      moves.push({
        id: t.id,
        kind: 'trade',
        date,
        teamId: side.teamId,
        adds,
        drops,
        inNames: other.gives,
        outNames: side.gives,
      })
    }
  }
  return { unresolved, moves: moves.sort((a, b) => b.date - a.date || a.id.localeCompare(b.id)) }
}

const scorePool = (ids, players, slots) =>
  optimalLineup(
    [...ids].map(id => players.get(id)),
    slots
  )

// `weekData` supplies all roster IDs and scoring/eligibility for rostered
// players and the outgoing players no longer rostered. No imputation for a
// missing player record. Reverse newer moves first so marginal credit sums
// to the net roster difference rather than counting competition for a slot twice.
export function replayWeek({ week, kickoff, moves, teamId, entries, players, slots }) {
  const actual = new Map(entries.map(p => [p.playerId, p]))
  let roster = new Set(actual.keys())
  const laterChanges = new Set()
  const receipts = []
  let ungraded = 0
  for (const move of moves) {
    if (move.teamId !== teamId) continue
    const touched = [...move.adds, ...move.drops]
    const retired = touched.some(id => laterChanges.has(id))
    for (const id of touched) laterChanges.add(id)
    // Score whole scoring periods only; a midweek move can end an old
    // stint, but isn't credited for games that may already have kicked off.
    if (move.date >= kickoff || retired || (move.kind === 'waiver' && !move.adds.length)) continue
    if (
      !move.adds.every(id => roster.has(id)) ||
      move.drops.some(id => roster.has(id)) ||
      [...roster, ...move.drops].some(id => !players.has(id))
    ) {
      ungraded++
      continue
    }
    const before = new Set(roster)
    for (const id of move.adds) before.delete(id)
    for (const id of move.drops) before.add(id)
    const started = move.adds.map(id => actual.get(id)).filter(p => p && STARTER_SLOTS.has(p.lineupSlotId))
    const withMove = scorePool(roster, players, slots)
    const withoutMove = scorePool(before, players, slots)
    receipts.push({
      week,
      kind: move.kind,
      incoming: move.inNames,
      outgoing: move.outNames,
      withMove,
      withoutMove,
      net: round(withMove - withoutMove),
      starts: started.length,
      starterPoints: round(started.reduce((sum, p) => sum + p.points, 0)),
    })
    roster = before
  }
  return { receipts, ungraded }
}

export function rosterDropMoves(transactions = []) {
  const seen = new Set()
  const moves = []
  for (const tx of transactions) {
    if (tx?.status !== 'EXECUTED' || tx.type !== 'ROSTER' || !ownerOf(tx.teamId)) continue
    const id = String(tx.id ?? tx.transactionId ?? '')
    const date = Number(tx.processDate ?? tx.proposedDate ?? tx.statusDate)
    const drops = (tx.items ?? [])
      .filter(i => i?.type === 'DROP' && playerId(Number(i.playerId)))
      .map(i => Number(i.playerId))
    if (!id || seen.has(id) || !Number.isFinite(date) || !drops.length) continue
    seen.add(id)
    moves.push({ id, kind: 'waiver', date, teamId: tx.teamId, adds: [], drops, inNames: [], outNames: [] })
  }
  return moves
}

function playerScore(player, week, teamEntry, allowZero = false) {
  if (!Array.isArray(player.eligibleSlots)) return null
  const points = weekScoreOf(player, week)
  // A rostered bye scores zero, per sit/start. For players outside the
  // weekly rosters, require the pool to carry week actuals (confirming ESPN
  // returned the requested historical week) before treating a bye/DNP as zero.
  if (points == null && !teamEntry && !(allowZero && Array.isArray(player.stats))) return null
  return {
    playerId: player.id,
    points: points ?? 0,
    elig: player.eligibleSlots.filter(slot => STARTER_SLOTS.has(slot)),
    lineupSlotId: teamEntry?.lineupSlotId,
  }
}

export function readWeek(week, roster, pool = []) {
  const players = new Map()
  const teams = new Map()
  const poolHasWeek = pool.some(item => weekScoreOf(item.player ?? item, week) != null)
  for (const item of pool) {
    const p = playerScore(item.player ?? item, week, null, poolHasWeek)
    if (p && playerId(p.playerId)) players.set(p.playerId, p)
  }
  for (const t of roster.teams ?? []) {
    if (!t.roster?.entries?.length) continue
    const entries = t.roster.entries.map(e => {
      const p = e.playerPoolEntry?.player
      return p && playerId(e.playerId) ? playerScore({ ...p, id: e.playerId }, week, e) : null
    })
    if (entries.some(p => p == null)) continue
    teams.set(t.id, entries)
    for (const p of entries) players.set(p.playerId, p)
  }
  return { teams, players }
}

export function buildManagerOfTheYear({ season, league, weeks, starts, moves, unresolved, verified, throughPeriod }) {
  const counts = league.settings?.rosterSettings?.lineupSlotCounts
  if (!counts) throw new Error('ESPN lineup slot counts missing')
  const slots = starterSlotList(counts)
  if (!slots.length) throw new Error('ESPN returned no supported starter slots')
  const games = extractGames(league, season)
  const matchupPeriods = league.settings?.scheduleSettings?.matchupPeriods ?? {}
  const completed = game =>
    matchupPeriods[game.week]?.every(period => period <= throughPeriod) && matchupPeriods[game.week].length
  const regular = games.filter(g => !g.playoff && completed(g))
  const playoffs = games.filter(g => g.winnersBracket && completed(g))
  const finalPeriod = Math.max(0, ...Object.keys(matchupPeriods).map(Number))
  const finished = finalPeriod > 0 && playoffs.some(g => g.week === finalPeriod && g.winner !== 'tie')
  const rows = new Map(
    league.teams
      .filter(t => ownerOf(t.id))
      .map(t => [
        t.id,
        {
          owner: ownerOf(t.id),
          team: t.name || t.abbrev || ownerOf(t.id),
          perfect: 0,
          flips: 0,
          avoidable: 0,
          playoffs: false,
          playoffWins: 0,
          waiver: 0,
          trade: 0,
          lineup: [],
          moves: [],
        },
      ])
  )
  if (!rows.size) throw new Error('No league teams found')
  for (const g of playoffs) {
    for (const id of [g.homeId, g.awayId]) if (rows.has(id)) rows.get(id).playoffs = true
    const win = rows.get(g.winner === 'home' ? g.homeId : g.winner === 'away' ? g.awayId : null)
    if (win) win.playoffWins++
  }

  const totals = new Map()
  let missingLineups = 0
  let ungraded = 0
  const scoreByKey = new Map()
  const weekRows = []
  for (const week of new Set(regular.map(g => g.week))) {
    // Current Der Bruden regular-season matchups cover exactly one scoring
    // period. Don't silently grade by matchup ID if that ever changes.
    const periods = matchupPeriods[week] ?? []
    const period = periods.length === 1 ? periods[0] : null
    const d = weeks.get(period)
    const gamesThisWeek = regular.filter(g => g.week === week)
    for (const g of gamesThisWeek) {
      for (const [id, actual, opponent, oppScore] of [
        [g.homeId, g.homeScore, g.awayId, g.awayScore],
        [g.awayId, g.awayScore, g.homeId, g.homeScore],
      ]) {
        const row = rows.get(id)
        if (!row) continue
        const entries = d?.teams.get(id)
        if (!entries) {
          missingLineups++
          continue
        }
        const scored = scoreTeamWeek(entries, slots)
        if (Math.abs(scored.actual - actual) >= PERFECT_EPS) {
          missingLineups++
          continue
        }
        scoreByKey.set(`${season}:${week}:${id}`, scored)
        weekRows.push({ ...scored, season, week, owner: row.owner })
        const sum = totals.get(id) ?? { actual: 0, optimal: 0 }
        sum.actual += scored.actual
        sum.optimal += scored.optimal
        totals.set(id, sum)
        if (scored.perfect) {
          row.perfect++
          row.lineup.push({ week, opponent: ownerOf(opponent), actual, oppScore, result: 'perfect' })
        }
        if (!starts[period] || !starts[period + 1]) {
          ungraded++
          continue
        }
        // Exclude later moves, but include moves made during the week so
        // that they can end a stint before the end-of-week roster snapshot.
        const active = moves.filter(m => m.date < starts[period + 1])
        const replay = replayWeek({
          week,
          kickoff: starts[period],
          moves: active,
          teamId: id,
          entries,
          players: d.players,
          slots,
        })
        ungraded += replay.ungraded
        row.moves.push(...replay.receipts)
        for (const r of replay.receipts) row[r.kind] += r.net
      }
    }
  }
  const weekAverage = computeWeekAvg(weekRows)
  // A partial league-week cannot define league-average efficiency.
  for (const week of new Set(regular.map(g => g.week))) {
    const ids = new Set(
      regular
        .filter(g => g.week === week)
        .flatMap(g => [g.homeId, g.awayId])
        .filter(ownerOf)
    )
    if ([...ids].some(id => !scoreByKey.has(`${season}:${week}:${id}`))) weekAverage.delete(`${season}:${week}`)
  }
  for (const r of findManagerWinsAdded(regular, scoreByKey, weekAverage, ownerOf)) {
    const row = rows.get(r.teamId)
    if (!row) continue
    if (r.result === 'avoidable') {
      row.avoidable++
      row.lineup.push({ ...r, opponent: r.opp })
    } else if (scoreByKey.get(`${season}:${r.week}:${r.teamId}`)?.perfect) {
      row.flips++
      const receipt = row.lineup.find(p => p.week === r.week && p.result === 'perfect')
      Object.assign(receipt, { result: 'flip', expected: r.expected })
    }
  }
  const expectedRegularGames = (league.schedule ?? []).filter(
    g =>
      g.playoffTierType === 'NONE' &&
      g.home &&
      g.away &&
      (!matchupPeriods[g.matchupPeriodId]?.length || completed({ week: g.matchupPeriodId }))
  ).length
  missingLineups += Math.max(0, expectedRegularGames - regular.length) * 2
  const complete = verified && !missingLineups && !unresolved && !ungraded && regular.length > 0
  for (const [id, r] of rows.entries()) {
    const sum = totals.get(id)
    r.efficiency = sum && sum.optimal > 0 ? efficiencyOf(sum.actual, sum.optimal) : null
    r.waiver = round(r.waiver)
    r.trade = round(r.trade)
    r.score = complete
      ? round(
          r.perfect * WEIGHTS.perfect +
            r.flips * WEIGHTS.flip +
            r.avoidable * WEIGHTS.avoidable +
            (r.waiver + r.trade) / WEIGHTS.rosterPoints +
            Number(r.playoffs) * WEIGHTS.berth +
            r.playoffWins * WEIGHTS.playoffWin
        )
      : null
    r.lineup.sort((a, b) => a.week - b.week)
  }
  const ranked = [...rows.values()].sort((a, b) => b.score - a.score || a.owner.localeCompare(b.owner))
  return {
    season,
    weights: WEIGHTS,
    finished,
    complete,
    verified,
    missingLineups,
    unresolved,
    ungraded,
    rows: ranked,
    winners: complete && finished ? ranked.filter(r => r.score === ranked[0].score).map(r => r.owner) : [],
  }
}

export async function main(args = process.argv.slice(2), fetchImpl = globalThis.fetch) {
  if (args.some(arg => !/^\d{4}$/.test(arg) && !['--dry-run', '--verified-ledgers'].includes(arg))) {
    throw new Error('Usage: generate-manager-of-the-year.mjs [season] [--dry-run] [--verified-ledgers]')
  }
  const season = Number(args.find(a => /^\d{4}$/.test(a))) || FIRST_SEASON
  if (season < FIRST_SEASON) throw new Error('Award replays start in 2026')
  applyEnvFile(path.join(root, 'scripts/.env'))
  applyEnvFile(path.join(root, '.env'))
  const headers = espnAuthHeaders(process.env, 'derbruden.com manager of the year generator')
  const url = seasonLeagueUrl(season)
  const read = (u, h = headers) => fetchJson(fetchImpl, u, { headers: h })
  const [league, nfl] = await Promise.all([
    read(url + '?view=mTeam&view=mMatchupScore&view=mSettings'),
    read(`${API_BASE}/seasons/${season}?view=proTeamSchedules_wl`, {}),
  ])
  const starts = kickoffByWeek(nfl)
  const waivers = JSON.parse(fs.readFileSync(path.join(dataDir, 'waivers.json'), 'utf8'))
  const trades = JSON.parse(fs.readFileSync(path.join(dataDir, 'trades.json'), 'utf8'))
  const names = JSON.parse(fs.readFileSync(path.join(root, 'scripts/waiver-players.json'), 'utf8'))
  const draftDate = Number(league.settings?.draftSettings?.date)
  const throughPeriod = latestCompletedWeek(league.status)
  if (!Number.isInteger(throughPeriod)) throw new Error('ESPN has no completed scoring periods')
  const weekIds = new Set(
    extractGames(league, season)
      .filter(g => !g.playoff)
      .flatMap(g => league.settings?.scheduleSettings?.matchupPeriods?.[g.week] ?? [])
      .filter(id => id <= throughPeriod)
  )
  const rawRosters = new Map()
  const rawRosterTx = []
  const rosterNames = []
  const rosterTxFilter = JSON.stringify({ transactions: { filterType: { value: ['ROSTER'] } } })
  for (const week of weekIds) {
    const [data, txData] = await Promise.all([
      read(url + `?view=mRoster&scoringPeriodId=${week}`),
      read(url + `?view=mTransactions2&scoringPeriodId=${week}`, {
        ...headers,
        'X-Fantasy-Filter': rosterTxFilter,
      }),
    ])
    rawRosters.set(week, data)
    rawRosterTx.push(...(txData.transactions ?? []))
    for (const team of data.teams ?? []) {
      for (const entry of team.roster?.entries ?? []) {
        rosterNames.push([entry.playerPoolEntry?.player?.fullName, entry.playerId])
      }
    }
  }
  const { moves: ledger, unresolved } = ledgerMoves(
    waivers,
    trades,
    names,
    season,
    draftDate > 0 ? draftDate : null,
    rosterNames
  )
  const moves = [...ledger, ...rosterDropMoves(rawRosterTx)].sort((a, b) => b.date - a.date || a.id.localeCompare(b.id))
  const weeks = new Map()
  for (const week of weekIds) {
    const roster = rawRosters.get(week)
    const rosterIds = new Set((roster.teams ?? []).flatMap(t => t.roster?.entries?.map(e => e.playerId) ?? []))
    const ids = [...new Set(moves.flatMap(m => m.drops))].filter(id => !rosterIds.has(id))
    let pool = []
    if (ids.length) {
      const filter = JSON.stringify({ players: { filterIds: { value: ids } } })
      const data = await read(url + `?view=kona_player_info&scoringPeriodId=${week}`, {
        ...headers,
        'X-Fantasy-Filter': filter,
      })
      pool = data.players ?? []
    }
    weeks.set(week, readWeek(week, roster, pool))
  }
  const result = buildManagerOfTheYear({
    season,
    league,
    weeks,
    starts,
    moves,
    unresolved,
    throughPeriod,
    verified:
      args.includes('--verified-ledgers') && draftDate > 0 && waivers.season === season && trades.season === season,
  })
  if (!args.includes('--dry-run')) {
    const file = path.join(dataDir, 'manager-of-the-year.json')
    const archive = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { seasons: {} }
    archive.seasons[season] = result
    writeJsonAtomic(file, archive)
  }
  console.log(
    `Manager of the Year ${season}: ${result.rows.length} managers; ${result.complete ? 'scored' : 'provisional'}; ` +
      `ledgers verified: ${result.verified}; ${result.missingLineups} missing lineups, ` +
      `${result.unresolved} unresolved moves, ${result.ungraded} ungraded roster checks`
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err.message)
    process.exitCode = 1
  })
}
