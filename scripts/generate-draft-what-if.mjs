#!/usr/bin/env node
// Draft What-If generator. For a season (default 2026), evaluates each
// owner's non-keeper draft picks against every non-keeper player drafted by
// another team within the next 6 overall picks (a sliding window).
//
// Each swap is scored via weekly optimal-lineup replay against the owner's
// actual rostered pool (reusing generate-sit-start's optimalLineup engine),
// then replayed through regular-season standings and the 6-team playoff
// bracket match-by-match to show wins added, playoff qualification flips,
// and deeper playoff runs. Up to 2 distinct swaps are kept per owner.
//
// Usage:
//   node scripts/generate-draft-what-if.mjs [--offline] [--include-live] [season]
// --offline reuses scripts/.whatif-cache and never hits the network.
// --include-live treats completed-but-not-yet-finalized playoff weeks using
//   ESPN totalPointsLive / pointsByScoringPeriod scores.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TEAM_OWNERS } from './team-owners.js'
import { isFilledPick, pickRoundLabel } from './generate-drafts.js'
import {
  optimalLineup,
  rosterWeek,
  SLOT_COUNT_FALLBACK,
  STARTER_SLOTS,
  starterSlotList,
} from './generate-sit-start.mjs'
import {
  applyEnvFile,
  espnAuthHeaders,
  fetchJson as espnFetchJson,
  LEAGUE_ID_DEFAULT,
  seasonLeagueUrl,
} from './lib/espn.mjs'
import { escapeHtml, ownerLink, upsertSection, writeJsonAtomic } from './lib/html.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const USER_AGENT = 'derbruden.com draft what-if generator'
const DEFAULT_SEASON = 2026
export const DEFAULT_WINDOW = 6
export const MAX_WHATIFS_PER_OWNER = 2

const CACHE_DIR = path.join(__dirname, '.whatif-cache')
const DRAFT_PLAYERS_PATH = path.join(__dirname, 'draft-players.json')
const DATA_PATH = path.join(__dirname, '../static/data/draft-what-if.json')
const PAGE_PATH = path.join(__dirname, '../src/draft-what-if.html')

export const WHATIF_START = '<!-- DRAFT_WHATIF_START -->'
export const WHATIF_END = '<!-- DRAFT_WHATIF_END -->'

const POSITION_BY_DEFAULT_ID = {
  1: 'QB',
  2: 'RB',
  3: 'WR',
  4: 'TE',
  5: 'K',
  16: 'D/ST',
}

export const FINISH_RANK = {
  missed: 0,
  qf: 1,
  sf: 2,
  final_pending: 3,
  runner_up: 4,
  champion: 5,
}

export const FINISH_LABEL = {
  missed: 'Missed playoffs',
  qf: 'Quarterfinal exit',
  sf: 'Semifinal exit',
  final_pending: 'Reached championship (pending)',
  runner_up: 'Runner-up',
  champion: 'Champion',
}

function round1(n) {
  return Math.round(n * 10) / 10
}

function round2(n) {
  return Math.round(n * 100) / 100
}

function fmt1(n) {
  return round1(n).toFixed(1)
}

function fmtSigned1(n) {
  const r = round1(n)
  if (r > 0) return `+${r.toFixed(1)}`
  if (r < 0) return r.toFixed(1)
  return '0.0'
}

function fmtSignedInt(n) {
  if (n > 0) return `+${n}`
  return String(n)
}

export function fmtRecordDelta(winsAdded, tiesAdded = 0, { includeUnit = true } = {}) {
  if (tiesAdded === 0) return includeUnit ? `${fmtSignedInt(winsAdded)} W` : fmtSignedInt(winsAdded)
  if (winsAdded === 0) return `${fmtSignedInt(tiesAdded)} T`
  return `${fmtSignedInt(winsAdded)} W, ${fmtSignedInt(tiesAdded)} T`
}

export function fmtRecordDeltaLong(winsAdded, tiesAdded = 0) {
  const parts = []
  if (winsAdded !== 0) parts.push(`${fmtSignedInt(winsAdded)} ${Math.abs(winsAdded) === 1 ? 'win' : 'wins'}`)
  if (tiesAdded !== 0) parts.push(`${fmtSignedInt(tiesAdded)} ${Math.abs(tiesAdded) === 1 ? 'tie' : 'ties'}`)
  return parts.length ? parts.join(', ') : '0 wins'
}

function fmtRecord(rec) {
  return rec.ties > 0 ? `${rec.wins}-${rec.losses}-${rec.ties}` : `${rec.wins}-${rec.losses}`
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

function authHeaders() {
  return espnAuthHeaders(process.env, USER_AGENT)
}

function cacheRead(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, name), 'utf8'))
  } catch {
    return null
  }
}

function cacheWrite(name, data) {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  fs.writeFileSync(path.join(CACHE_DIR, name), JSON.stringify(data))
}

function loadDraftPlayerCache(cachePath = DRAFT_PLAYERS_PATH) {
  try {
    return JSON.parse(fs.readFileSync(cachePath, 'utf8')).players || {}
  } catch {
    return {}
  }
}

async function fetchJson(url, extraHeaders = {}) {
  return espnFetchJson(fetch, url, { headers: { ...authHeaders(), ...extraHeaders } })
}

async function loadLeague(season, offline) {
  const name = `league-${season}.json`
  if (offline) {
    const cached = cacheRead(name)
    if (!cached) throw new Error(`No cached league for ${season} (offline mode)`)
    return cached
  }
  const url = seasonLeagueUrl(season) + '?view=mSettings&view=mTeam&view=mMatchupScore&view=mDraftDetail'
  const data = await fetchJson(url)
  cacheWrite(name, data)
  await sleep(120)
  return data
}

async function loadDraftedPlayers(season, playerIds, offline) {
  const name = `players-${season}.json`
  if (offline) {
    const cached = cacheRead(name)
    if (!cached) throw new Error(`No cached players for ${season} (offline mode)`)
    return cached
  }
  const url = seasonLeagueUrl(season) + '?view=kona_player_info'
  const filter = {
    players: {
      filterIds: { value: playerIds },
      filterStatsForTopScoringPeriodIds: { value: 18, additionalValue: [`00${season}`] },
    },
  }
  const data = await fetchJson(url, { 'x-fantasy-filter': JSON.stringify(filter) })
  cacheWrite(name, data)
  await sleep(120)
  return data
}

async function loadRoster(season, week, offline) {
  const name = `roster-${season}-sp-${week}.json`
  const cached = cacheRead(name)
  if (cached) return cached
  if (offline) throw new Error(`No cached roster for ${season} week ${week} (offline mode)`)
  const url = seasonLeagueUrl(season) + `?view=mRoster&scoringPeriodId=${week}`
  const data = await fetchJson(url)
  cacheWrite(name, data)
  await sleep(120)
  return data
}

// ---------------------------------------------------------------------------
// Extraction helpers (pure)
// ---------------------------------------------------------------------------

export function extractDraftPicks(league) {
  const raw = league.draftDetail && Array.isArray(league.draftDetail.picks) ? league.draftDetail.picks : []
  return raw
    .filter(isFilledPick)
    .map(p => ({
      overallPickNumber: Number(p.overallPickNumber),
      roundId: Number(p.roundId),
      roundPickNumber: Number(p.roundPickNumber),
      teamId: Number(p.teamId),
      playerId: Number(p.playerId),
      keeper: Boolean(p.keeper),
    }))
    .sort((a, b) => a.overallPickNumber - b.overallPickNumber)
}

export function extractTeamMeta(league) {
  const teams = {}
  for (const t of league.teams || []) {
    const mapped = TEAM_OWNERS[t.id]
    teams[t.id] = {
      teamId: t.id,
      owner: mapped ? mapped.owner : t.abbrev || `Team ${t.id}`,
      name: (t.name || t.nickname || t.abbrev || `Team ${t.id}`).trim(),
    }
  }
  return teams
}

// Map playerId -> { name, pos, elig: number[], weeks: { [week]: number } }
// Only keeps actual weekly splits for the requested season.
export function extractPlayerStats(kona, season, draftPlayerCache = {}) {
  const out = new Map()
  for (const entry of kona.players || []) {
    const p = entry.player
    if (!p) continue
    const id = Number(entry.id ?? p.id)
    const cached = draftPlayerCache[`${season}:${id}`] || {}
    const weeks = {}
    for (const s of p.stats || []) {
      if (s.seasonId !== season) continue
      if (s.statSourceId !== 0 || s.statSplitTypeId !== 1) continue
      const w = Number(s.scoringPeriodId)
      if (!Number.isFinite(w) || w <= 0) continue
      weeks[w] = round2(Number(s.appliedTotal) || 0)
    }
    const elig = (p.eligibleSlots || []).filter(s => STARTER_SLOTS.has(s))
    out.set(id, {
      playerId: id,
      name: cached.name || p.fullName || `Player ${id}`,
      pos: cached.pos || POSITION_BY_DEFAULT_ID[p.defaultPositionId] || '',
      pro: cached.pro || '',
      elig,
      weeks,
    })
  }
  return out
}

function isDecidedWinner(winner) {
  return winner === 'HOME' || winner === 'AWAY' || winner === 'tie' || winner === 'TIE'
}

function liveSideScore(side, week) {
  if (!side) return null
  if (side.totalPointsLive != null) return round2(Number(side.totalPointsLive) || 0)
  const byPeriod = side.pointsByScoringPeriod
  if (byPeriod && byPeriod[week] != null) return round2(Number(byPeriod[week]) || 0)
  return null
}

// Extract regular-season matchups, playoff week status, and per-week team scores.
// When includeLive is true, playoff weeks whose games have finished on the field
// but are still marked winner === 'UNDECIDED' by ESPN overnight processing are
// treated as decided using totalPointsLive / pointsByScoringPeriod scores.
export function extractScheduleData(league, { includeLive = false } = {}) {
  const regWeeks = Number(league.settings?.scheduleSettings?.matchupPeriodCount) || 13
  const playoffTeamCount = Number(league.settings?.scheduleSettings?.playoffTeamCount) || 6
  const schedule = league.schedule || []

  const regGames = []
  const teamWeekScores = new Map() // week -> Map<teamId, score>
  const decidedPlayoffSet = new Set()
  const pendingPlayoffSet = new Set()

  const recordScore = (week, teamId, pts) => {
    if (!teamWeekScores.has(week)) teamWeekScores.set(week, new Map())
    teamWeekScores.get(week).set(Number(teamId), round2(Number(pts) || 0))
  }

  for (const m of schedule) {
    const week = Number(m.matchupPeriodId)
    if (!Number.isFinite(week) || week <= 0) continue
    const tier = m.playoffTierType || 'NONE'
    const hasBoth = Boolean(m.home && m.away && m.home.teamId != null && m.away.teamId != null)
    const decided = isDecidedWinner(m.winner)

    if (tier === 'NONE' && week <= regWeeks) {
      if (!hasBoth || !decided) continue
      const homeId = Number(m.home.teamId)
      const awayId = Number(m.away.teamId)
      const homeScore = round2(Number(m.home.totalPoints) || 0)
      const awayScore = round2(Number(m.away.totalPoints) || 0)
      regGames.push({
        week,
        homeId,
        awayId,
        homeScore,
        awayScore,
        winner: homeScore > awayScore ? 'HOME' : awayScore > homeScore ? 'AWAY' : 'TIE',
      })
      recordScore(week, homeId, homeScore)
      recordScore(week, awayId, awayScore)
    } else if (week > regWeeks) {
      const homeLive = includeLive && !decided ? liveSideScore(m.home, week) : null
      const awayLive = includeLive && !decided ? liveSideScore(m.away, week) : null
      const liveDecided =
        includeLive && !decided && hasBoth && homeLive != null && awayLive != null && (homeLive !== 0 || awayLive !== 0)
      const effDecided = decided || liveDecided

      if (tier === 'WINNERS_BRACKET' && hasBoth) {
        if (effDecided) decidedPlayoffSet.add(week)
        else pendingPlayoffSet.add(week)
      }
      // Record scores for every team in this playoff week (including byes and consolation games).
      if (m.home && m.home.teamId != null) {
        if (decided) {
          recordScore(week, m.home.teamId, m.home.totalPoints)
        } else if (liveDecided || (!hasBoth && homeLive != null)) {
          recordScore(week, m.home.teamId, homeLive)
        } else if (!hasBoth) {
          recordScore(week, m.home.teamId, m.home.totalPoints)
        }
      }
      if (m.away && m.away.teamId != null) {
        if (decided) {
          recordScore(week, m.away.teamId, m.away.totalPoints)
        } else if (liveDecided) {
          recordScore(week, m.away.teamId, awayLive)
        }
      }
    }
  }

  // A playoff week with any decided winners-bracket matchup is decided, not pending.
  for (const w of decidedPlayoffSet) pendingPlayoffSet.delete(w)

  const decidedPlayoffWeeks = [...decidedPlayoffSet].sort((a, b) => a - b)
  const pendingPlayoffWeeks = [...pendingPlayoffSet].sort((a, b) => a - b)

  return {
    regWeeks,
    playoffTeamCount,
    regGames,
    decidedPlayoffWeeks,
    pendingPlayoffWeeks,
    teamWeekScores,
  }
}

// ---------------------------------------------------------------------------
// Standings & 6-team Playoff Bracket Simulation
// ---------------------------------------------------------------------------

export function computeStandings(teamIds, games, playoffTeamCount = 6) {
  const byTeam = new Map()
  for (const id of teamIds) {
    byTeam.set(id, { teamId: id, wins: 0, losses: 0, ties: 0, pf: 0 })
  }
  for (const g of games) {
    const h = byTeam.get(g.homeId)
    const a = byTeam.get(g.awayId)
    if (h) h.pf = round2(h.pf + g.homeScore)
    if (a) a.pf = round2(a.pf + g.awayScore)
    if (g.homeScore > g.awayScore) {
      if (h) h.wins += 1
      if (a) a.losses += 1
    } else if (g.awayScore > g.homeScore) {
      if (a) a.wins += 1
      if (h) h.losses += 1
    } else {
      if (h) h.ties += 1
      if (a) a.ties += 1
    }
  }
  const rows = [...byTeam.values()]
  rows.sort((a, b) => {
    const aw = a.wins + 0.5 * a.ties
    const bw = b.wins + 0.5 * b.ties
    return bw - aw || b.pf - a.pf || a.teamId - b.teamId
  })
  rows.forEach((r, idx) => {
    r.seed = idx + 1
    r.madePlayoffs = r.seed <= playoffTeamCount
  })
  return rows
}

function playMatch(week, round, teamA, teamB, scoresByTeam) {
  const scoreA = scoresByTeam?.get(teamA.teamId) ?? 0
  const scoreB = scoresByTeam?.get(teamB.teamId) ?? 0
  // Higher seed (lower seed number) wins a playoff tie.
  const aWins = scoreA > scoreB || (scoreA === scoreB && teamA.seed < teamB.seed)
  const winner = aWins ? teamA : teamB
  const loser = aWins ? teamB : teamA
  return {
    week,
    round,
    teamA,
    teamB,
    scoreA: round2(scoreA),
    scoreB: round2(scoreB),
    winner,
    loser,
  }
}

// Simulate the standard 6-team ESPN bracket (top 2 byes in round 1;
// QF: #4 vs #5 -> meets #1 in SF, #3 vs #6 -> meets #2 in SF; Final).
export function simulateBracket({
  standings,
  teamWeekScores,
  regWeeks = 13,
  decidedPlayoffWeeks = [],
  pendingPlayoffWeeks = [],
  playoffTeamCount = 6,
}) {
  const byTeam = new Map()
  for (const r of standings) {
    byTeam.set(r.teamId, {
      teamId: r.teamId,
      seed: r.seed,
      madePlayoffs: r.madePlayoffs,
      hadBye: r.seed <= 2 && r.madePlayoffs,
      finish: r.madePlayoffs ? 'qf' : 'missed',
      finishRank: r.madePlayoffs ? FINISH_RANK.qf : FINISH_RANK.missed,
      matches: [],
    })
  }

  const seeds = standings.slice(0, playoffTeamCount)
  if (seeds.length < 6 || playoffTeamCount !== 6) {
    return byTeam
  }

  const wQF = regWeeks + 1
  const wSF = regWeeks + 2
  const wFinal = regWeeks + 3
  const decidedSet = new Set(decidedPlayoffWeeks)
  const pendingSet = new Set(pendingPlayoffWeeks)

  const recordOutcome = (m, elimFinish) => {
    const recA = byTeam.get(m.teamA.teamId)
    const recB = byTeam.get(m.teamB.teamId)
    recA.matches.push({
      week: m.week,
      round: m.round,
      oppTeamId: m.teamB.teamId,
      oppSeed: m.teamB.seed,
      teamScore: m.scoreA,
      oppScore: m.scoreB,
      result: m.winner.teamId === m.teamA.teamId ? 'W' : 'L',
    })
    recB.matches.push({
      week: m.week,
      round: m.round,
      oppTeamId: m.teamA.teamId,
      oppSeed: m.teamA.seed,
      teamScore: m.scoreB,
      oppScore: m.scoreA,
      result: m.winner.teamId === m.teamB.teamId ? 'W' : 'L',
    })
    const loserRec = byTeam.get(m.loser.teamId)
    loserRec.finish = elimFinish
    loserRec.finishRank = FINISH_RANK[elimFinish]
  }

  // Round 1: Quarterfinals (seeds 1 and 2 get byes)
  if (!decidedSet.has(wQF)) return byTeam
  const qfScores = teamWeekScores.get(wQF)
  for (const byeTeam of [seeds[0], seeds[1]]) {
    byTeam.get(byeTeam.teamId).matches.push({
      week: wQF,
      round: 'Quarterfinal',
      oppTeamId: null,
      oppSeed: null,
      teamScore: round2(qfScores?.get(byeTeam.teamId) ?? 0),
      oppScore: null,
      result: 'BYE',
    })
  }
  const qf1 = playMatch(wQF, 'Quarterfinal', seeds[3], seeds[4], qfScores) // #4 vs #5
  const qf2 = playMatch(wQF, 'Quarterfinal', seeds[2], seeds[5], qfScores) // #3 vs #6
  recordOutcome(qf1, 'qf')
  recordOutcome(qf2, 'qf')

  // Round 2: Semifinals (#1 vs winner QF1, #2 vs winner QF2)
  if (!decidedSet.has(wSF)) {
    for (const t of [seeds[0], seeds[1], qf1.winner, qf2.winner]) {
      const rec = byTeam.get(t.teamId)
      rec.finish = 'sf'
      rec.finishRank = FINISH_RANK.sf
    }
    return byTeam
  }
  const sfScores = teamWeekScores.get(wSF)
  const sf1 = playMatch(wSF, 'Semifinal', seeds[0], qf1.winner, sfScores)
  const sf2 = playMatch(wSF, 'Semifinal', seeds[1], qf2.winner, sfScores)
  recordOutcome(sf1, 'sf')
  recordOutcome(sf2, 'sf')

  // Round 3: Championship
  if (decidedSet.has(wFinal)) {
    const finalScores = teamWeekScores.get(wFinal)
    const champMatch = playMatch(wFinal, 'Championship', sf1.winner, sf2.winner, finalScores)
    recordOutcome(champMatch, 'runner_up')
    const champRec = byTeam.get(champMatch.winner.teamId)
    champRec.finish = 'champion'
    champRec.finishRank = FINISH_RANK.champion
  } else if (pendingSet.has(wFinal)) {
    const f1 = sf1.winner
    const f2 = sf2.winner
    byTeam.get(f1.teamId).matches.push({
      week: wFinal,
      round: 'Championship',
      oppTeamId: f2.teamId,
      oppSeed: f2.seed,
      teamScore: null,
      oppScore: null,
      result: 'PENDING',
    })
    byTeam.get(f2.teamId).matches.push({
      week: wFinal,
      round: 'Championship',
      oppTeamId: f1.teamId,
      oppSeed: f1.seed,
      teamScore: null,
      oppScore: null,
      result: 'PENDING',
    })
    byTeam.get(f1.teamId).finish = 'final_pending'
    byTeam.get(f1.teamId).finishRank = FINISH_RANK.final_pending
    byTeam.get(f2.teamId).finish = 'final_pending'
    byTeam.get(f2.teamId).finishRank = FINISH_RANK.final_pending
  } else {
    for (const t of [sf1.winner, sf2.winner]) {
      byTeam.get(t.teamId).finish = 'final_pending'
      byTeam.get(t.teamId).finishRank = FINISH_RANK.final_pending
    }
  }

  return byTeam
}

// ---------------------------------------------------------------------------
// Candidate Generation & Swap Evaluation
// ---------------------------------------------------------------------------

// Sliding window of `windowSize` picks strictly after each non-keeper pick.
// Keepers are excluded on both sides; a team's own later picks are skipped.
export function candidateSwapsForTeam(teamId, picks, { windowSize = DEFAULT_WINDOW, excludeKeepers = true } = {}) {
  const swaps = []
  for (const pick of picks) {
    if (pick.teamId !== teamId) continue
    if (excludeKeepers && pick.keeper) continue
    const minOverall = pick.overallPickNumber + 1
    const maxOverall = pick.overallPickNumber + windowSize
    for (const cand of picks) {
      if (cand.overallPickNumber < minOverall || cand.overallPickNumber > maxOverall) continue
      if (excludeKeepers && cand.keeper) continue
      if (cand.teamId === teamId) continue
      if (cand.playerId === pick.playerId) continue
      swaps.push({ draftedPick: pick, candPick: cand })
    }
  }
  return swaps
}

// Optimal-lineup delta for one week when replacing draftedId with candPlayer.
export function weekSwapDelta(rosterEntries, draftedId, candPlayer, week, slots) {
  const basePool = rosterEntries.map(e => ({ points: e.points, elig: e.elig }))
  const baseOptimal = optimalLineup(basePool, slots)

  const hasCandAlready = rosterEntries.some(e => e.playerId === candPlayer.playerId)
  const swappedPool = rosterEntries.filter(e => e.playerId !== draftedId).map(e => ({ points: e.points, elig: e.elig }))

  const candPts = candPlayer.weeks[week]
  if (!hasCandAlready && candPts != null && candPlayer.elig.length > 0) {
    swappedPool.push({ points: candPts, elig: candPlayer.elig })
  }

  const swappedOptimal = optimalLineup(swappedPool, slots)
  return {
    baseOptimal,
    swappedOptimal,
    delta: round2(swappedOptimal - baseOptimal),
  }
}

export function buildPlayoffHeadline(actual, hyp, playoffImpact) {
  if (!actual.madePlayoffs && hyp.madePlayoffs) {
    return `Makes playoffs (#${actual.seed} -> #${hyp.seed}) - ${FINISH_LABEL[hyp.finish]}`
  }
  if (actual.madePlayoffs && !hyp.madePlayoffs) {
    return `Drops out of playoffs (#${actual.seed} -> #${hyp.seed})`
  }
  if (hyp.finishRank > actual.finishRank) {
    return `${FINISH_LABEL[actual.finish]} -> ${FINISH_LABEL[hyp.finish]}`
  }
  if (hyp.finishRank < actual.finishRank) {
    return `${FINISH_LABEL[actual.finish]} -> ${FINISH_LABEL[hyp.finish]}`
  }
  if (hyp.madePlayoffs && !actual.hadBye && hyp.hadBye) {
    return `Earns 1st-round bye (#${actual.seed} -> #${hyp.seed}), still ${FINISH_LABEL[hyp.finish].toLowerCase()}`
  }
  if (hyp.seed < actual.seed) {
    return `Improves seed (#${actual.seed} -> #${hyp.seed}), ${FINISH_LABEL[hyp.finish].toLowerCase()}`
  }
  if (playoffImpact.winEquivAdded > 0) {
    return `${fmtRecordDeltaLong(playoffImpact.winsAdded, playoffImpact.tiesAdded)} in reg season, same ${FINISH_LABEL[hyp.finish].toLowerCase()}`
  }
  return `No standings change (${FINISH_LABEL[hyp.finish].toLowerCase()})`
}

export function evaluateSwap({
  teamId,
  draftedPick,
  candPick,
  rostersByWeek,
  playerStats,
  slots,
  regWeeks,
  decidedPlayoffWeeks,
  pendingPlayoffWeeks,
  regGames,
  teamWeekScores,
  actualStandings,
  actualBracket,
  teamIds,
  playoffTeamCount,
  teamMeta,
}) {
  const draftedInfo = playerStats.get(draftedPick.playerId) || {
    playerId: draftedPick.playerId,
    name: `Player ${draftedPick.playerId}`,
    pos: '',
    pro: '',
    elig: [],
    weeks: {},
  }
  const candInfo = playerStats.get(candPick.playerId) || {
    playerId: candPick.playerId,
    name: `Player ${candPick.playerId}`,
    pos: '',
    pro: '',
    elig: [],
    weeks: {},
  }

  const allWeeks = []
  for (let w = 1; w <= regWeeks; w++) allWeeks.push(w)
  for (const w of decidedPlayoffWeeks) allWeeks.push(w)

  const deltaByWeek = new Map()
  const weekly = []
  let regNetPts = 0
  let playoffNetPts = 0
  let weeksHelped = 0
  let weeksHurt = 0
  let draftedRegPts = 0
  let candRegPts = 0
  let draftedPlayoffPts = 0
  let candPlayoffPts = 0

  for (const w of allWeeks) {
    const entries = rostersByWeek.get(w)?.[teamId] || []
    const { delta } = weekSwapDelta(entries, draftedPick.playerId, candInfo, w, slots)
    deltaByWeek.set(w, delta)

    const dPts = draftedInfo.weeks[w] ?? 0
    const cPts = candInfo.weeks[w] ?? 0
    const isReg = w <= regWeeks

    if (isReg) {
      regNetPts = round2(regNetPts + delta)
      draftedRegPts = round2(draftedRegPts + dPts)
      candRegPts = round2(candRegPts + cPts)
      if (delta > 0.005) weeksHelped += 1
      else if (delta < -0.005) weeksHurt += 1
    } else {
      playoffNetPts = round2(playoffNetPts + delta)
      draftedPlayoffPts = round2(draftedPlayoffPts + dPts)
      candPlayoffPts = round2(candPlayoffPts + cPts)
    }

    const actualScore = teamWeekScores.get(w)?.get(teamId) ?? null
    const hypScore = actualScore != null ? round2(actualScore + delta) : null
    weekly.push({
      week: w,
      phase: isReg ? 'reg' : 'playoff',
      draftedPts: round2(dPts),
      candPts: round2(cPts),
      delta,
      actualTeamScore: actualScore,
      hypTeamScore: hypScore,
    })
  }

  // Recompute regular-season games with this team's weekly delta applied.
  const flippedGames = []
  const hypGames = regGames.map(g => {
    if (g.homeId !== teamId && g.awayId !== teamId) return g
    const d = deltaByWeek.get(g.week) || 0
    const isHome = g.homeId === teamId
    const newHome = isHome ? round2(g.homeScore + d) : g.homeScore
    const newAway = isHome ? g.awayScore : round2(g.awayScore + d)
    const oldOutcome =
      (isHome && g.homeScore > g.awayScore) || (!isHome && g.awayScore > g.homeScore)
        ? 'W'
        : g.homeScore === g.awayScore
          ? 'T'
          : 'L'
    const newOutcome =
      (isHome && newHome > newAway) || (!isHome && newAway > newHome) ? 'W' : newHome === newAway ? 'T' : 'L'

    const oppTeamId = isHome ? g.awayId : g.homeId
    const teamActual = isHome ? g.homeScore : g.awayScore
    const teamHyp = isHome ? newHome : newAway
    const oppScore = isHome ? g.awayScore : g.homeScore

    // Annotate weekly row with opponent & flip
    const wRow = weekly.find(r => r.week === g.week)
    if (wRow) {
      wRow.oppOwner = teamMeta[oppTeamId]?.owner || `T${oppTeamId}`
      wRow.oppScore = oppScore
      wRow.actualOutcome = oldOutcome
      wRow.hypOutcome = newOutcome
      wRow.flipped = oldOutcome !== newOutcome
    }

    if (oldOutcome !== newOutcome) {
      flippedGames.push({
        week: g.week,
        oppTeamId,
        oppOwner: teamMeta[oppTeamId]?.owner || `T${oppTeamId}`,
        actualScore: teamActual,
        hypScore: teamHyp,
        oppScore,
        delta: d,
        from: oldOutcome,
        to: newOutcome,
      })
    }

    return {
      ...g,
      homeScore: newHome,
      awayScore: newAway,
      winner: newHome > newAway ? 'HOME' : newAway > newHome ? 'AWAY' : 'TIE',
    }
  })

  const hypStandings = computeStandings(teamIds, hypGames, playoffTeamCount)

  // Clone playoff week scores with this team's playoff deltas applied.
  const hypTeamWeekScores = new Map()
  for (const [w, map] of teamWeekScores.entries()) {
    const next = new Map(map)
    if (w > regWeeks && next.has(teamId)) {
      next.set(teamId, round2(next.get(teamId) + (deltaByWeek.get(w) || 0)))
    }
    hypTeamWeekScores.set(w, next)
  }

  const hypBracket = simulateBracket({
    standings: hypStandings,
    teamWeekScores: hypTeamWeekScores,
    regWeeks,
    decidedPlayoffWeeks,
    pendingPlayoffWeeks,
    playoffTeamCount,
  })

  const actualRow = actualStandings.find(r => r.teamId === teamId)
  const hypRow = hypStandings.find(r => r.teamId === teamId)
  const actualBr = actualBracket.get(teamId)
  const hypBr = hypBracket.get(teamId)

  const winsAdded = hypRow.wins - actualRow.wins
  const tiesAdded = hypRow.ties - actualRow.ties
  const winEquivAdded = round1(hypRow.wins + 0.5 * hypRow.ties - (actualRow.wins + 0.5 * actualRow.ties))
  const formatMatches = matches =>
    matches.map(m => ({
      ...m,
      oppOwner: m.oppTeamId != null ? teamMeta[m.oppTeamId]?.owner || `T${m.oppTeamId}` : null,
      delta: m.week != null ? deltaByWeek.get(m.week) || 0 : 0,
    }))

  const cutoffRow = hypStandings[playoffTeamCount - 1]
  const ptsShortOfPlayoffs =
    !hypRow.madePlayoffs && cutoffRow
      ? {
          winsBack: round1(cutoffRow.wins + 0.5 * cutoffRow.ties - (hypRow.wins + 0.5 * hypRow.ties)),
          pfDiff: round2(hypRow.pf - cutoffRow.pf),
          cutoffOwner: teamMeta[cutoffRow.teamId]?.owner || `T${cutoffRow.teamId}`,
        }
      : null

  const playoffImpact = {
    actualRecord: fmtRecord(actualRow),
    hypRecord: fmtRecord(hypRow),
    actualWins: actualRow.wins,
    hypWins: hypRow.wins,
    winsAdded,
    tiesAdded,
    winEquivAdded,
    actualPf: round1(actualRow.pf),
    hypPf: round1(hypRow.pf),
    pfAdded: round1(regNetPts),
    actualSeed: actualRow.seed,
    hypSeed: hypRow.seed,
    actualMadePlayoffs: actualRow.madePlayoffs,
    hypMadePlayoffs: hypRow.madePlayoffs,
    madePlayoffsFlip: !actualRow.madePlayoffs && hypRow.madePlayoffs,
    actualHadBye: actualBr.hadBye,
    hypHadBye: hypBr.hadBye,
    actualFinish: actualBr.finish,
    actualFinishLabel: FINISH_LABEL[actualBr.finish],
    actualFinishRank: actualBr.finishRank,
    hypFinish: hypBr.finish,
    hypFinishLabel: FINISH_LABEL[hypBr.finish],
    hypFinishRank: hypBr.finishRank,
    playoffImproved:
      (!actualRow.madePlayoffs && hypRow.madePlayoffs) ||
      hypBr.finishRank > actualBr.finishRank ||
      (hypRow.madePlayoffs && !actualBr.hadBye && hypBr.hadBye),
    actualMatches: formatMatches(actualBr.matches),
    hypMatches: formatMatches(hypBr.matches),
    ptsShortOfPlayoffs,
  }
  playoffImpact.headline = buildPlayoffHeadline(actualBr, hypBr, playoffImpact)

  return {
    drafted: {
      playerId: draftedPick.playerId,
      name: draftedInfo.name,
      pos: draftedInfo.pos,
      pro: draftedInfo.pro,
      roundId: draftedPick.roundId,
      roundPickNumber: draftedPick.roundPickNumber,
      overallPickNumber: draftedPick.overallPickNumber,
      pickLabel: pickRoundLabel(draftedPick),
      regPts: round1(draftedRegPts),
      playoffPts: round1(draftedPlayoffPts),
    },
    passedOn: {
      playerId: candPick.playerId,
      name: candInfo.name,
      pos: candInfo.pos,
      pro: candInfo.pro,
      roundId: candPick.roundId,
      roundPickNumber: candPick.roundPickNumber,
      overallPickNumber: candPick.overallPickNumber,
      pickLabel: pickRoundLabel(candPick),
      picksLater: candPick.overallPickNumber - draftedPick.overallPickNumber,
      draftedByTeamId: candPick.teamId,
      draftedByOwner: teamMeta[candPick.teamId]?.owner || `T${candPick.teamId}`,
      regPts: round1(candRegPts),
      playoffPts: round1(candPlayoffPts),
    },
    regNetPts: round1(regNetPts),
    regNetPtsExact: regNetPts,
    playoffNetPts: round1(playoffNetPts),
    totalNetPts: round1(regNetPts + playoffNetPts),
    weeksHelped,
    weeksHurt,
    flippedGames,
    playoffImpact,
    weekly,
  }
}

// Playoff impact score for sorting swaps and owners by:
// playoff impact > regular-season wins added > regular-season net PF.
export function playoffImpactScore(swap) {
  if (!swap) {
    return { tier: -2, finishGain: -99, upgradedFinishRank: -1, winEquiv: -99, regNetPts: -Infinity }
  }
  const pi = swap.playoffImpact
  const finishGain = pi.hypFinishRank - pi.actualFinishRank
  const byeGain = pi.hypMadePlayoffs && !pi.actualHadBye && pi.hypHadBye ? 1 : 0
  let tier = 0
  if (pi.madePlayoffsFlip || finishGain > 0) tier = 2
  else if (byeGain > 0) tier = 1
  else if (finishGain < 0) tier = -1
  return {
    tier,
    finishGain,
    // Only differentiate by destination round when the swap upgraded playoff finish.
    upgradedFinishRank: tier === 2 ? pi.hypFinishRank : 0,
    winEquiv: pi.winEquivAdded ?? pi.winsAdded ?? 0,
    regNetPts: swap.regNetPtsExact ?? swap.regNetPts ?? 0,
  }
}

export function compareSwapImpact(a, b) {
  const sa = playoffImpactScore(a)
  const sb = playoffImpactScore(b)
  return (
    sb.tier - sa.tier ||
    sb.finishGain - sa.finishGain ||
    sb.upgradedFinishRank - sa.upgradedFinishRank ||
    sb.winEquiv - sa.winEquiv ||
    sb.regNetPts - sa.regNetPts
  )
}

// Keep up to `limit` positive-impact swaps (selected by regular-season net PF)
// with distinct drafted picks and distinct passed-on players, then order the
// selected swaps by playoff impact > wins > net PF.
export function selectTopWhatIfs(swaps, limit = MAX_WHATIFS_PER_OWNER) {
  if (limit <= 0) return []
  const positive = swaps.filter(s => s.regNetPtsExact > 0.05)
  positive.sort(
    (a, b) =>
      b.regNetPtsExact - a.regNetPtsExact ||
      b.playoffImpact.winsAdded - a.playoffImpact.winsAdded ||
      b.playoffImpact.hypFinishRank -
        b.playoffImpact.actualFinishRank -
        (a.playoffImpact.hypFinishRank - a.playoffImpact.actualFinishRank) ||
      a.drafted.overallPickNumber - b.drafted.overallPickNumber
  )

  const chosen = []
  const usedDrafted = new Set()
  const usedCand = new Set()
  for (const s of positive) {
    if (usedDrafted.has(s.drafted.overallPickNumber)) continue
    if (usedCand.has(s.passedOn.playerId)) continue
    usedDrafted.add(s.drafted.overallPickNumber)
    usedCand.add(s.passedOn.playerId)
    chosen.push(s)
    if (chosen.length >= limit) break
  }
  chosen.sort(compareSwapImpact)
  return chosen
}

export function computeSeasonWhatIfs({
  season,
  league,
  kona,
  rostersByWeek,
  draftPlayerCache = {},
  windowSize = DEFAULT_WINDOW,
  limit = MAX_WHATIFS_PER_OWNER,
  includeLive = false,
}) {
  const picks = extractDraftPicks(league)
  const teamMeta = extractTeamMeta(league)
  const playerStats = extractPlayerStats(kona, season, draftPlayerCache)
  const { regWeeks, playoffTeamCount, regGames, decidedPlayoffWeeks, pendingPlayoffWeeks, teamWeekScores } =
    extractScheduleData(league, { includeLive })

  const slotCounts = league.settings?.rosterSettings?.lineupSlotCounts || SLOT_COUNT_FALLBACK
  const slots = starterSlotList(slotCounts)
  const teamIds = Object.keys(teamMeta)
    .map(Number)
    .sort((a, b) => a - b)

  const actualStandings = computeStandings(teamIds, regGames, playoffTeamCount)
  const actualBracket = simulateBracket({
    standings: actualStandings,
    teamWeekScores,
    regWeeks,
    decidedPlayoffWeeks,
    pendingPlayoffWeeks,
    playoffTeamCount,
  })

  const owners = []
  for (const teamId of teamIds) {
    const meta = teamMeta[teamId]
    const standing = actualStandings.find(r => r.teamId === teamId)
    const bracket = actualBracket.get(teamId)
    const candidates = candidateSwapsForTeam(teamId, picks, { windowSize, excludeKeepers: true })
    const evaluated = candidates.map(({ draftedPick, candPick }) =>
      evaluateSwap({
        teamId,
        draftedPick,
        candPick,
        rostersByWeek,
        playerStats,
        slots,
        regWeeks,
        decidedPlayoffWeeks,
        pendingPlayoffWeeks,
        regGames,
        teamWeekScores,
        actualStandings,
        actualBracket,
        teamIds,
        playoffTeamCount,
        teamMeta,
      })
    )
    const whatIfs = selectTopWhatIfs(evaluated, limit)
    owners.push({
      teamId,
      owner: meta.owner,
      team: meta.name,
      actual: {
        record: fmtRecord(standing),
        wins: standing.wins,
        losses: standing.losses,
        ties: standing.ties,
        pf: round1(standing.pf),
        seed: standing.seed,
        madePlayoffs: standing.madePlayoffs,
        finish: bracket.finish,
        finishLabel: FINISH_LABEL[bracket.finish],
        finishRank: bracket.finishRank,
        matches: bracket.matches.map(m => ({
          ...m,
          oppOwner: m.oppTeamId != null ? teamMeta[m.oppTeamId]?.owner || `T${m.oppTeamId}` : null,
        })),
      },
      topNetPts: whatIfs[0]?.regNetPts ?? 0,
      whatIfs,
    })
  }

  // Order owners by playoff impact > wins added > regular-season net PF.
  owners.sort(
    (a, b) =>
      compareSwapImpact(a.whatIfs[0], b.whatIfs[0]) || a.actual.seed - b.actual.seed || a.owner.localeCompare(b.owner)
  )

  return {
    season,
    leagueId: Number(process.env.FANTASY_LEAGUE_ID || LEAGUE_ID_DEFAULT),
    generated: new Date().toISOString().slice(0, 10),
    windowSize,
    limitPerOwner: limit,
    regWeeks,
    playoffTeamCount,
    decidedPlayoffWeeks,
    pendingPlayoffWeeks,
    keeperCount: picks.filter(p => p.keeper).length,
    owners,
  }
}

// ---------------------------------------------------------------------------
// HTML Rendering
// ---------------------------------------------------------------------------

function posTag(pos, pro) {
  const parts = [pos, pro].filter(Boolean)
  return parts.length ? ` <span class="meta">(${escapeHtml(parts.join(', '))})</span>` : ''
}

function playoffBadge(pi) {
  if (pi.madePlayoffsFlip) {
    const extra = pi.hypFinishRank >= FINISH_RANK.sf ? ` &middot; ${escapeHtml(pi.hypFinishLabel)}` : ''
    return `<span class="badge impact-major">Made playoffs (#${pi.actualSeed} &rarr; #${pi.hypSeed})${extra}</span>`
  }
  if (pi.hypFinishRank > pi.actualFinishRank) {
    return `<span class="badge impact-major">${escapeHtml(pi.hypFinishLabel)}</span>`
  }
  if (pi.hypFinishRank < pi.actualFinishRank) {
    return `<span class="badge impact-down">Harder draw: ${escapeHtml(pi.hypFinishLabel)}</span>`
  }
  if (pi.hypMadePlayoffs && !pi.actualHadBye && pi.hypHadBye) {
    return `<span class="badge impact-seed">1st-round bye (#${pi.actualSeed} &rarr; #${pi.hypSeed})</span>`
  }
  if (pi.winEquivAdded > 0) {
    return `<span class="badge impact-wins">${escapeHtml(fmtRecordDeltaLong(pi.winsAdded, pi.tiesAdded))}</span>`
  }
  if (pi.winEquivAdded < 0) {
    return `<span class="badge impact-down">${escapeHtml(fmtRecordDeltaLong(pi.winsAdded, pi.tiesAdded))}</span>`
  }
  return `<span class="badge impact-flat">No finish change</span>`
}

function renderMatchLine(m, showDelta) {
  if (m.result === 'BYE') {
    return `<li><strong>W${m.week} ${escapeHtml(m.round)}:</strong> First-round bye <span class="meta">(${fmt1(m.teamScore)} pts)</span></li>`
  }
  if (m.result === 'PENDING') {
    return `<li><strong>W${m.week} ${escapeHtml(m.round)}:</strong> vs #${m.oppSeed} ${ownerLink(m.oppOwner)} <span class="meta">(in progress)</span></li>`
  }
  const resCls = m.result === 'W' ? 'res-win' : 'res-loss'
  const deltaTxt =
    showDelta && Math.abs(m.delta) >= 0.05 ? ` <span class="meta">(${fmtSigned1(m.delta)} swap)</span>` : ''
  return `<li><strong>W${m.week} ${escapeHtml(m.round)}:</strong> <span class="${resCls}">${m.result}</span> vs #${m.oppSeed} ${ownerLink(m.oppOwner)}, ${fmt1(m.teamScore)}&ndash;${fmt1(m.oppScore)}${deltaTxt}</li>`
}

function renderPlayoffComparison(pi) {
  if (!pi.actualMadePlayoffs && !pi.hypMadePlayoffs) {
    const short = pi.ptsShortOfPlayoffs
    const shortNote = short
      ? short.winsBack > 0
        ? `Still ${short.winsBack} ${short.winsBack === 1 ? 'win' : 'wins'} behind #6 (${escapeHtml(short.cutoffOwner)}).`
        : `Still ${fmt1(Math.abs(short.pfDiff))} PF behind #6 (${escapeHtml(short.cutoffOwner)}) on tiebreak.`
      : ''
    return `<div class="playoff-box">
      <p class="playoff-summary"><strong>Playoff impact:</strong> Missed playoffs (#${pi.actualSeed} &rarr; #${pi.hypSeed}). ${shortNote}</p>
    </div>`
  }

  const actualList = pi.actualMadePlayoffs
    ? `<ul class="match-list">${pi.actualMatches.map(m => renderMatchLine(m, false)).join('')}</ul>`
    : `<p class="match-empty">Missed playoffs (#${pi.actualSeed} seed)</p>`

  const hypList = pi.hypMadePlayoffs
    ? `<ul class="match-list">${pi.hypMatches.map(m => renderMatchLine(m, true)).join('')}</ul>`
    : `<p class="match-empty">Dropped out of playoffs (#${pi.hypSeed} seed)</p>`

  return `<div class="playoff-box ${pi.playoffImproved ? 'playoff-upgraded' : ''}">
    <p class="playoff-summary"><strong>Playoff impact:</strong> ${escapeHtml(pi.headline).replace(/->/g, '&rarr;')}</p>
    <div class="bracket-compare">
      <div class="bracket-col">
        <h4>Actual (#${pi.actualSeed} &middot; ${escapeHtml(pi.actualFinishLabel)})</h4>
        ${actualList}
      </div>
      <div class="bracket-col">
        <h4>What-If (#${pi.hypSeed} &middot; ${escapeHtml(pi.hypFinishLabel)})</h4>
        ${hypList}
      </div>
    </div>
  </div>`
}

function renderWeeklyDetails(w) {
  const rows = w.weekly
    .map(r => {
      const opp = r.oppOwner ? `${escapeHtml(r.oppOwner)} (${fmt1(r.oppScore)})` : '&mdash;'
      const score = r.actualTeamScore != null ? `${fmt1(r.actualTeamScore)} &rarr; ${fmt1(r.hypTeamScore)}` : '&mdash;'
      const actual = r.actualOutcome || (r.phase === 'playoff' ? 'Playoff' : '&mdash;')
      const diffCls = r.hypOutcome === 'W' ? 'res-win' : r.hypOutcome === 'L' ? 'res-loss' : ''
      const diff = r.flipped
        ? `<strong class="${diffCls}">${r.actualOutcome} &rarr; ${r.hypOutcome}</strong>`
        : r.phase === 'playoff'
          ? '<span class="meta">See bracket</span>'
          : '<span class="meta">&mdash;</span>'
      const deltaCls = r.delta > 0.05 ? 'delta-pos' : r.delta < -0.05 ? 'delta-neg' : ''
      return `<tr class="${r.flipped ? 'row-flip' : ''}">
        <td class="number">W${r.week}${r.phase === 'playoff' ? '*' : ''}</td>
        <td class="number">${fmt1(r.draftedPts)}</td>
        <td class="number">${fmt1(r.candPts)}</td>
        <td class="number ${deltaCls}">${fmtSigned1(r.delta)}</td>
        <td class="number">${score}</td>
        <td>${opp}</td>
        <td>${actual}</td>
        <td>${diff}</td>
      </tr>`
    })
    .join('\n')

  return `<details class="weekly-details">
    <summary>Week-by-week replay (${w.weeksHelped} reg wks helped${w.weeksHurt ? `, ${w.weeksHurt} hurt` : ''})</summary>
    <div class="table-container"><table class="stats-table compact">
      <thead>
        <tr>
          <th scope="col" class="number">Wk</th>
          <th scope="col" class="number">${escapeHtml(w.drafted.name)}</th>
          <th scope="col" class="number">${escapeHtml(w.passedOn.name)}</th>
          <th scope="col" class="number">Lineup &Delta;</th>
          <th scope="col" class="number">Team score</th>
          <th scope="col">Opponent</th>
          <th scope="col">Actual</th>
          <th scope="col">Diff</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table></div>
  </details>`
}

function renderWhatIfItem(ownerCode, w, idx) {
  const pi = w.playoffImpact
  const flipText =
    w.flippedGames.length > 0
      ? w.flippedGames
          .map(
            f =>
              `W${f.week} vs ${ownerLink(f.oppOwner)} (${fmt1(f.actualScore)} &rarr; ${fmt1(f.hypScore)} vs ${fmt1(f.oppScore)}, ${f.from}&rarr;${f.to})`
          )
          .join('; ')
      : 'None'

  return `<article class="whatif-item" id="owner-${ownerCode.toLowerCase()}-${idx + 1}">
    <div class="whatif-head">
      <span class="whatif-rank">#${idx + 1}</span>
      <span class="pick-tag">${escapeHtml(w.drafted.pickLabel)} (#${w.drafted.overallPickNumber})</span>
      ${playoffBadge(pi)}
    </div>
    <div class="swap-line">
      <div class="swap-side">
        <span class="swap-label">Drafted</span>
        <strong class="player-name">${escapeHtml(w.drafted.name)}</strong>${posTag(w.drafted.pos, w.drafted.pro)}
        <span class="player-pts">${fmt1(w.drafted.regPts)} reg pts</span>
      </div>
      <div class="swap-arrow" aria-hidden="true">&rarr;</div>
      <div class="swap-side">
        <span class="swap-label">Passed on (${w.passedOn.picksLater} ${w.passedOn.picksLater === 1 ? 'pick' : 'picks'} later by ${ownerLink(w.passedOn.draftedByOwner)})</span>
        <strong class="player-name">${escapeHtml(w.passedOn.name)}</strong>${posTag(w.passedOn.pos, w.passedOn.pro)}
        <span class="player-pts">${fmt1(w.passedOn.regPts)} reg pts &middot; ${escapeHtml(w.passedOn.pickLabel)} (#${w.passedOn.overallPickNumber})</span>
      </div>
    </div>
    <div class="metrics-strip">
      <div class="metric">
        <span class="metric-label">Reg-season net PF</span>
        <span class="metric-value delta-pos">${fmtSigned1(w.regNetPts)}</span>
      </div>
      <div class="metric">
        <span class="metric-label">Reg-season record</span>
        <span class="metric-value">${escapeHtml(pi.actualRecord)} &rarr; ${escapeHtml(pi.hypRecord)} (${escapeHtml(fmtRecordDelta(pi.winsAdded, pi.tiesAdded))})</span>
      </div>
      <div class="metric">
        <span class="metric-label">Seed</span>
        <span class="metric-value">#${pi.actualSeed} &rarr; #${pi.hypSeed}</span>
      </div>
      <div class="metric">
        <span class="metric-label">Playoff net PF</span>
        <span class="metric-value">${fmtSigned1(w.playoffNetPts)}</span>
      </div>
    </div>
    <p class="flips-line"><strong>Flipped reg-season games:</strong> ${flipText}</p>
    ${renderPlayoffComparison(pi)}
    ${renderWeeklyDetails(w)}
  </article>`
}

function renderPlayoffHighlights(data) {
  const highlights = []
  for (const o of data.owners) {
    o.whatIfs.forEach((w, idx) => {
      const pi = w.playoffImpact
      if (pi.madePlayoffsFlip || pi.hypFinishRank > pi.actualFinishRank) {
        highlights.push({ owner: o.owner, team: o.team, idx, w, pi })
      }
    })
  }
  if (!highlights.length) return ''

  highlights.sort(
    (a, b) =>
      Number(b.pi.hypFinishRank > b.pi.actualFinishRank) - Number(a.pi.hypFinishRank > a.pi.actualFinishRank) ||
      b.pi.hypFinishRank - a.pi.hypFinishRank ||
      b.w.regNetPts - a.w.regNetPts
  )

  const cards = highlights
    .map(({ owner, idx, w, pi }) => {
      const tag = pi.madePlayoffsFlip ? 'Playoff berth flip' : 'Deeper playoff run'
      return `<a class="highlight-card" href="#owner-${owner.toLowerCase()}-${idx + 1}">
        <span class="highlight-kicker">${tag} &middot; ${escapeHtml(owner)} (#${idx + 1} What-If)</span>
        <strong class="highlight-swap">${escapeHtml(w.drafted.name)} &rarr; ${escapeHtml(w.passedOn.name)}</strong>
        <span class="highlight-stat">${fmtSigned1(w.regNetPts)} reg PF &middot; ${escapeHtml(pi.actualRecord)} &rarr; ${escapeHtml(pi.hypRecord)} (#${pi.actualSeed} &rarr; #${pi.hypSeed})</span>
        <span class="highlight-outcome">${escapeHtml(pi.headline).replace(/->/g, '&rarr;')}</span>
      </a>`
    })
    .join('\n')

  return `<h2>Playoff swing highlights</h2>
<p class="section-note">Swaps across the league that would have flipped a playoff berth or carried an owner deeper in the ${data.season} bracket.</p>
<div class="highlights-grid">${cards}</div>`
}

function renderSummaryTable(data) {
  const rows = data.owners
    .map(o => {
      const top = o.whatIfs[0]
      if (!top) {
        return `<tr>
          <td class="owner"><a href="#owner-${o.owner.toLowerCase()}">${escapeHtml(o.owner)}</a></td>
          <td>${escapeHtml(o.team)}</td>
          <td class="number">${escapeHtml(o.actual.record)} (#${o.actual.seed})</td>
          <td>No positive swap in window</td>
          <td class="number">0.0</td>
          <td class="number">0</td>
          <td>${escapeHtml(o.actual.finishLabel)}</td>
        </tr>`
      }
      const pi = top.playoffImpact
      const second = o.whatIfs[1]
      const secondMajor =
        second &&
        (second.playoffImpact.madePlayoffsFlip ||
          second.playoffImpact.hypFinishRank > second.playoffImpact.actualFinishRank)
      const secondNote = secondMajor
        ? `<div class="second-note"><a href="#owner-${o.owner.toLowerCase()}-2">#2 (${escapeHtml(second.passedOn.name)}): ${escapeHtml(second.playoffImpact.madePlayoffsFlip ? `Made playoffs (#${second.playoffImpact.hypSeed})` : second.playoffImpact.hypFinishLabel)}</a></div>`
        : ''
      const swapDesc = `${escapeHtml(top.drafted.name)} &rarr; <strong>${escapeHtml(top.passedOn.name)}</strong> <span class="meta">(${escapeHtml(top.drafted.pickLabel)})</span>`
      const rowCls = pi.madePlayoffsFlip || pi.hypFinishRank > pi.actualFinishRank || secondMajor ? 'row-upgrade' : ''
      return `<tr class="${rowCls}">
        <td class="owner"><a href="#owner-${o.owner.toLowerCase()}">${escapeHtml(o.owner)}</a></td>
        <td>${escapeHtml(o.team)}</td>
        <td class="number">${escapeHtml(o.actual.record)} (#${o.actual.seed})</td>
        <td>${swapDesc}</td>
        <td class="number delta-pos">${fmtSigned1(top.regNetPts)}</td>
        <td class="number">${escapeHtml(fmtRecordDelta(pi.winsAdded, pi.tiesAdded, { includeUnit: false }))}</td>
        <td>${playoffBadge(pi)}${secondNote}</td>
      </tr>`
    })
    .join('\n')

  return `<div class="table-container"><table class="stats-table">
    <caption class="visually-hidden">${data.season} Draft What-If league summary</caption>
    <thead>
      <tr>
        <th scope="col">Owner</th>
        <th scope="col">Team</th>
        <th scope="col" class="number">Actual</th>
        <th scope="col">#1 What-If swap</th>
        <th scope="col" class="number">Net PF</th>
        <th scope="col" class="number">Wins</th>
        <th scope="col">Playoff impact</th>
      </tr>
    </thead>
    <tbody>
${rows}
    </tbody>
  </table></div>`
}

export function renderPageContent(data) {
  const ownerSections = data.owners
    .map(o => {
      const items =
        o.whatIfs.length > 0
          ? o.whatIfs.map((w, i) => renderWhatIfItem(o.owner, w, i)).join('\n')
          : `<p class="section-note">No positive what-if swaps found inside the ${data.windowSize}-pick sliding window.</p>`
      return `<section class="owner-card" id="owner-${o.owner.toLowerCase()}">
        <div class="owner-card-head">
          <h3>${ownerLink(o.owner)} &mdash; ${escapeHtml(o.team)}</h3>
          <p class="owner-baseline">Actual ${data.season}: <strong>${escapeHtml(o.actual.record)}</strong> &middot; ${fmt1(o.actual.pf)} PF &middot; #${o.actual.seed} seed &middot; ${escapeHtml(o.actual.finishLabel)}</p>
        </div>
        ${items}
      </section>`
    })
    .join('\n')

  const champWeek = data.regWeeks + 3
  const champDecided = (data.decidedPlayoffWeeks || []).includes(champWeek)

  return `<p class="section-note"><a href="./drafts.html#draft-${data.season}">&larr; Back to ${data.season} draft board</a> &middot; Updated ${escapeHtml(data.generated)}</p>
<p class="intro">What if each owner had taken one different player they passed over within the next <strong>${data.windowSize} picks</strong>? Analyzed via a sliding window with keepers excluded. Every swap is replayed week-by-week through each owner's actual rosters using optimal-lineup math, then fed into the ${data.season} standings and 6-team playoff bracket.</p>
${renderPlayoffHighlights(data)}
<h2>League summary</h2>
<p class="section-note">Sorted by playoff impact, then regular-season wins added, then net PF. Click an owner code to jump to both of their what-ifs and match-by-match playoff replays.</p>
${renderSummaryTable(data)}
<h2>Owner breakdown</h2>
${ownerSections}
<details class="methodology">
  <summary>How this works</summary>
  <p><strong>Candidate window:</strong> For each non-keeper pick an owner made in the ${data.season} draft, we test every non-keeper player drafted by another team within the next ${data.windowSize} overall picks (crossing round boundaries so picks near the snake turn get the same pool size). All ${data.keeperCount} keepers are excluded on both sides—you cannot swap out your own keeper or claim someone else's.</p>
  <p><strong>Lineup-aware replay:</strong> For every regular-season week (Weeks 1&ndash;${data.regWeeks}) and decided playoff week, we take the owner's actual rostered pool from ESPN, remove the drafted player if rostered, insert the passed-over player with their actual NFL score and slot eligibility, and compute the change in optimal legal starting lineup score (using the league's 2026 slot counts and benching negative scores for 0, matching <a href="./sit-start.html">Sit/Start</a>). This keeps roster context intact: passing on a backup QB when you already have a top starter only credits weeks the missed player actually improves your starting lineup.</p>
  <p><strong>Standings &amp; match-by-match playoffs:</strong> Adding each week's lineup delta to the owner's actual weekly score (holding all other teams' scores fixed) reveals flipped regular-season games, new W-L records (updating opponents' records in flipped matchups), and re-seeded 10-team standings (wins, then PF). This holds the gap between actual and optimal scoring fixed; it doesn't predict which starters a manager would have picked. Using those hypothetical seeds, we simulate the 6-team playoff bracket match-by-match (top 2 seeds get a W14 bye; W14 #4 vs #5 and #3 vs #6; W15 #1 vs W(4/5) and #2 vs W(3/6); W${champWeek} Championship${champDecided ? '' : ' once finalized'}), applying the swap's playoff-week lineup deltas to the target owner.</p>
  <p><strong>Selection:</strong> Each owner's top ${data.limitPerOwner} positive regular-season swaps (by net PF) are chosen with distinct drafted picks and distinct missed players, then sorted by playoff impact, wins added, and net PF. Each scenario is independent: we don't redraft the rest of the league, remove the player from another team's roster, assign the original pick to a new team, or unwind later moves (for example, an actual waiver replacement stays on the roster).</p>
</details>`
}

const SOCIAL_DESCRIPTION = "How many more games would you have won if you didn't suck at drafting?"

function pageTemplate(content, season = DEFAULT_SEASON) {
  return `<!DOCTYPE html>
<html lang="en">

<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>DerBruden.com | ${season} Draft What-Ifs</title>
  <meta property="og:title" content="DerBruden.com | ${season} Draft What-Ifs">
  <meta property="og:description" content="${SOCIAL_DESCRIPTION}">
  <meta property="og:url" content="https://derbruden.com/draft-what-if.html">
  <meta property="og:image" content="https://derbruden.com/static/img/league-logo.webp?v=1">
  <meta property="og:type" content="website">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="DerBruden.com | ${season} Draft What-Ifs">
  <meta name="twitter:description" content="${SOCIAL_DESCRIPTION}">
  <meta name="twitter:image" content="https://derbruden.com/static/img/league-logo.webp?v=1">
  <!--#include file="partials/head-common.html" -->
  <style>
    h2 { margin-top: 36px; }
    .intro { max-width: 78ch; }
    .meta { color: var(--muted); font-size: 0.9em; font-weight: 400; }
    .delta-pos { color: var(--up); font-weight: 700; }
    .delta-neg { color: var(--down); font-weight: 700; }
    .res-win { color: var(--up); font-weight: 800; }
    .res-loss { color: var(--down); font-weight: 800; }
    .stats-table td.owner { font-weight: 700; white-space: nowrap; }
    .stats-table tr.row-upgrade { background: rgba(26, 127, 55, 0.08); }
    .stats-table tr.row-flip { background: rgba(161, 98, 7, 0.1); }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.78em;
      font-weight: 700;
      white-space: nowrap;
    }
    .badge.impact-major { background: var(--up); color: #fff; }
    .badge.impact-seed { background: var(--gold); color: #fff; }
    .badge.impact-wins { background: var(--accent); color: #fff; }
    .badge.impact-down { background: var(--down); color: #fff; }
    .badge.impact-flat { background: var(--line); color: var(--ink); }
    .second-note { margin-top: 4px; font-size: 0.8em; color: var(--muted); }
    .second-note a { text-decoration: underline; text-decoration-color: var(--accent); }

    .highlights-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 12px;
      margin: 12px 0 24px;
    }
    .highlight-card {
      display: flex;
      flex-direction: column;
      gap: 4px;
      background: var(--surface);
      border: 1px solid var(--line);
      border-left: 4px solid var(--up);
      border-radius: 6px;
      padding: 12px 14px;
      text-decoration: none;
    }
    .highlight-card:hover { border-color: var(--accent); text-decoration: none; }
    .highlight-kicker { font-size: 0.75em; text-transform: uppercase; letter-spacing: 0.05em; color: var(--up); font-weight: 800; }
    .highlight-swap { font-size: 1em; color: var(--ink); }
    .highlight-stat { font-size: 0.84em; color: var(--muted); }
    .highlight-outcome { font-size: 0.88em; font-weight: 700; color: var(--ink); margin-top: 2px; }

    .owner-card {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 18px 20px;
      margin: 22px 0;
    }
    .owner-card-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px 16px;
      border-bottom: 2px solid var(--line);
      padding-bottom: 10px;
      margin-bottom: 14px;
    }
    .owner-card-head h3 { margin: 0; font-size: 1.2rem; }
    .owner-baseline { margin: 0; font-size: 0.9em; color: var(--muted); }

    .whatif-item {
      padding: 14px 0;
    }
    .whatif-item + .whatif-item {
      border-top: 1px dashed var(--line);
      margin-top: 6px;
    }
    .whatif-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
    }
    .whatif-rank {
      font-weight: 900;
      font-size: 0.9em;
      padding: 2px 7px;
      border-radius: 4px;
      background: var(--th-bg);
      color: var(--th-fg);
    }
    .pick-tag {
      font-weight: 700;
      font-size: 0.88em;
      color: var(--muted);
    }

    .swap-line {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      gap: 10px 14px;
      align-items: center;
      padding: 12px 14px;
      background: var(--paper);
      border: 1px solid var(--line);
      border-radius: 6px;
      margin-bottom: 12px;
    }
    .swap-side { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .swap-label { font-size: 0.75em; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); font-weight: 700; }
    .player-name { font-size: 1.05em; }
    .player-pts { font-size: 0.85em; color: var(--muted); }
    .swap-arrow { font-size: 1.4em; font-weight: 900; color: var(--accent); text-align: center; }

    .metrics-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      margin-bottom: 10px;
    }
    .metric {
      background: var(--paper);
      border: 1px solid var(--line);
      border-radius: 6px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .metric-label { font-size: 0.74em; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .metric-value { font-size: 0.98em; font-weight: 700; }

    .flips-line { margin: 8px 0 10px; font-size: 0.9em; }

    .playoff-box {
      border: 1px solid var(--line);
      border-left: 4px solid var(--muted);
      border-radius: 6px;
      padding: 10px 14px;
      background: var(--paper);
      margin-bottom: 10px;
    }
    .playoff-box.playoff-upgraded {
      border-left-color: var(--up);
    }
    .playoff-summary { margin: 0 0 8px; font-size: 0.92em; }
    .bracket-compare {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px 20px;
    }
    .bracket-col h4 {
      margin: 0 0 6px;
      font-size: 0.82em;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
    }
    .match-list { margin: 0; padding-left: 18px; font-size: 0.88em; }
    .match-list li { margin: 3px 0; }
    .match-empty { margin: 0; font-size: 0.88em; color: var(--muted); font-style: italic; }

    .weekly-details { margin-top: 8px; font-size: 0.9em; }
    .weekly-details summary { cursor: pointer; color: var(--accent); font-weight: 600; }
    .stats-table.compact { font-size: 0.88em; margin-top: 8px; }

    @media (max-width: 760px) {
      .swap-line { grid-template-columns: 1fr; }
      .swap-arrow { transform: rotate(90deg); }
      .metrics-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .bracket-compare { grid-template-columns: 1fr; }
      .owner-card { padding: 14px; }
    }
  </style>
</head>

<body>
  <!--#include file="partials/site-header.html" -->

  <!--#include file="partials/nav.html" -->

  <main id="main">
    <div class="owner-logo-header">
      <img src="../static/img/league-logo.webp?v=1" alt="DB Logo" width="100" height="100">
      <h1>${season} Draft What-Ifs</h1>
    </div>
    ${WHATIF_START}
${content}
${WHATIF_END}
  </main>

  <!--#include file="partials/footer.html" -->
</body>

</html>
`
}

// ---------------------------------------------------------------------------
// CLI entrypoint
// ---------------------------------------------------------------------------

async function main() {
  applyEnvFile(path.join(__dirname, '.env'))

  const args = process.argv.slice(2)
  const offline = args.includes('--offline')
  const includeLive = args.includes('--include-live')
  const posArg = args.find(a => !a.startsWith('-'))
  const season = posArg ? Number(posArg) : DEFAULT_SEASON
  if (!Number.isFinite(season) || season < 2018) {
    throw new Error(`Invalid season: ${posArg}`)
  }

  if (!offline) authHeaders()

  console.log(`Loading ${season} league data${offline ? ' (offline cache)' : ''}...`)
  const league = await loadLeague(season, offline)
  const picks = extractDraftPicks(league)
  if (!picks.length) throw new Error(`No draft picks found for ${season}`)

  const playerIds = [...new Set(picks.map(p => p.playerId))]
  console.log(`Loading weekly stats for ${playerIds.length} drafted players...`)
  const kona = await loadDraftedPlayers(season, playerIds, offline)

  const { regWeeks, decidedPlayoffWeeks } = extractScheduleData(league, { includeLive })
  const weeksToFetch = []
  for (let w = 1; w <= regWeeks; w++) weeksToFetch.push(w)
  for (const w of decidedPlayoffWeeks) weeksToFetch.push(w)

  const rostersByWeek = new Map()
  for (const w of weeksToFetch) {
    const doc = await loadRoster(season, w, offline)
    rostersByWeek.set(w, rosterWeek(doc, w))
  }
  console.log(
    `Loaded rosters for ${weeksToFetch.length} weeks (W1-W${regWeeks}${decidedPlayoffWeeks.length ? ` + playoffs W${decidedPlayoffWeeks.join(', W')}` : ''}).`
  )

  const draftPlayerCache = loadDraftPlayerCache()
  const data = computeSeasonWhatIfs({
    season,
    league,
    kona,
    rostersByWeek,
    draftPlayerCache,
    windowSize: DEFAULT_WINDOW,
    limit: MAX_WHATIFS_PER_OWNER,
    includeLive,
  })

  writeJsonAtomic(DATA_PATH, data)
  console.log(`Wrote ${DATA_PATH}`)

  const contentHtml = renderPageContent(data)
  upsertSection({
    pagePath: PAGE_PATH,
    start: WHATIF_START,
    end: WHATIF_END,
    contentHtml,
    renderFull: html => pageTemplate(html, season),
  })
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  main().catch(err => {
    console.error(err.message)
    process.exit(1)
  })
}
