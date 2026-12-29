#!/usr/bin/env node
// ESPN fantasy waivers page generator. Fetches the current waiver order and
// this season's waiver moves, then writes static/data/waivers.json for
// src/transactions.html to render client-side.
//
// Moves are merged into a full-season ledger (newest first, uncapped) for
// the current season, and the player-name cache (scripts/waiver-players.json)
// is pruned to the current season too.
//
// Usage:
//   node scripts/generate-waivers.mjs [--dry-run]
// Config comes from the environment or a .env file at the repo root.
// Transactions need BOTH ESPN_S2 and SWID, like the trade watcher.

import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import { TEAM_OWNERS } from './team-owners.js'
import { authCookie, defaultSeason, fetchJson, leagueUrl, resolveConfig as baseResolveConfig } from './lib/espn.mjs'
import { writeJsonAtomic } from './lib/html.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_FILE = path.join(ROOT, 'static', 'data', 'waivers.json')
const PLAYERS_FILE = path.join(ROOT, 'scripts', 'waiver-players.json')
const ENV_FILE = path.join(ROOT, '.env')

const CORE_BASE = 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl'

const MOVE_TYPES = ['FREEAGENT', 'WAIVER']
const KEPT_STATUSES = new Set(['EXECUTED', 'PROPOSED'])

const CONFIG_KEYS = ['LEAGUE_ID', 'LEAGUE_YEAR', 'ESPN_S2', 'SWID', 'LEAGUE_HOST', 'WAIVERS_FILE']

function resolveConfig() {
  return baseResolveConfig(ENV_FILE, CONFIG_KEYS)
}

export function parseArgs(argv) {
  const args = { dryRun: false }
  for (const arg of argv) {
    if (arg === '--dry-run') args.dryRun = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return args
}

function txDate(tx) {
  const ms = tx.processDate ?? tx.proposedDate ?? tx.statusDate
  const n = Number(ms)
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null
}

// D/ST ids are -(16000 + NFL team core id), same shape as draft slots.
export function dslNflTeamId(playerId) {
  return playerId <= -16001 ? -playerId - 16000 : null
}

function ownerFor(teamId) {
  return TEAM_OWNERS[teamId]?.owner ?? null
}

// Turn one raw transaction into a move record, or null when it should not
// appear on the page (other statuses, malformed payloads). The player-name
// cache is keyed "<season>:<playerId>", so season must be passed to resolve
// names; bare "<playerId>" keys still work as a fallback (tests, old caches).
export function mapMove(tx, playerNames, season) {
  if (!KEPT_STATUSES.has(tx.status)) return null
  const items = Array.isArray(tx.items) ? tx.items : []
  const adds = []
  const drops = []
  const addIds = []
  const dropIds = []
  // FAAB bids sit on the transaction; totalValue on items is the fallback.
  let bid = Number(tx.bidAmount)
  if (!Number.isFinite(bid) || bid < 0) bid = 0

  for (const item of items) {
    const playerId = item.playerId ?? item.player?.id
    if (!playerId || playerId === -1) continue
    const fallback = [item.firstName, item.lastName].filter(Boolean).join(' ')
    const scoped = season != null ? playerNames[`${season}:${playerId}`] : undefined
    const name = scoped ?? playerNames[`${playerId}`] ?? playerNames[playerId] ?? (fallback || `Player ${playerId}`)
    if (item.type === 'ADD') {
      adds.push(name)
      addIds.push(Number(playerId))
      const value = Number(item.totalValue)
      if (Number.isFinite(value) && value > bid) bid = value
    } else if (item.type === 'DROP') {
      drops.push(name)
      dropIds.push(Number(playerId))
    }
  }

  // Waivers with no items are failed or empty claims; skip them.
  if (adds.length === 0 && drops.length === 0) return null

  return {
    id: String(tx.id ?? tx.transactionId),
    date: txDate(tx),
    event: typeof tx.type === 'string' ? tx.type : 'WAIVER',
    status: tx.status,
    teamId: tx.teamId,
    owner: ownerFor(tx.teamId),
    adds,
    drops,
    addIds,
    dropIds,
    bid: bid > 0 ? bid : null,
  }
}

export function buildOrder(teams, movesByTeam) {
  const rows = (teams ?? [])
    .filter(t => t && t.id != null)
    .map(t => ({
      rank: t.waiverRank ?? 9999,
      teamId: t.id,
      owner: ownerFor(t.id),
      name: t.name || [t.location, t.nickname].filter(Boolean).join(' ') || `Team ${t.id}`,
      wins: t.record?.overall?.wins ?? null,
      losses: t.record?.overall?.losses ?? null,
      ties: t.record?.overall?.ties ?? null,
      moves: movesByTeam[t.id] ?? 0,
    }))
  rows.sort((a, b) => a.rank - b.rank || a.teamId - b.teamId)
  return rows
}

function loadPlayerCache(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed.players ?? {}
  } catch {
    return {}
  }
}

// Load the previously published moves for this season, if any. They form
// the season ledger that each run's fresh transactions merge into (see
// mergeMoves). Returns null when there is no usable prior file.
function loadPreviousMoves(file, season) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed.season !== season || !Array.isArray(parsed.moves)) return null
    return parsed.moves
  } catch {
    return null
  }
}

// Merge one run's transactions into the season ledger, keyed by transaction
// id (fresh records win, so a PROPOSED claim that later executes updates in
// place). Keeping the full season ledger uncapped ensures the waiver-order
// move counts and table reflect every move of the season. Newest first.
export function mergeMoves(previous, fresh) {
  const byId = new Map()
  for (const m of previous ?? []) if (m?.id != null) byId.set(String(m.id), m)
  for (const m of fresh ?? []) if (m?.id != null) byId.set(String(m.id), m)
  return [...byId.values()].sort((a, b) => new Date(b.date ?? 0) - new Date(a.date ?? 0))
}

// Only the current season stays in the cache file.
export function prunePlayers(players, season) {
  const prefix = `${season}:`
  const kept = {}
  for (const [key, value] of Object.entries(players)) if (key.startsWith(prefix)) kept[key] = value
  return kept
}

async function resolvePlayerName(fetchImpl, season, playerId, players) {
  const key = `${season}:${playerId}`
  if (players[key]) return players[key]
  let name
  try {
    const nflTeamId = dslNflTeamId(playerId)
    if (nflTeamId) {
      const teamData = await fetchJson(fetchImpl, `${CORE_BASE}/seasons/${season}/teams/${nflTeamId}`)
      name = `${teamData.displayName || `Team ${nflTeamId}`} D/ST`
    } else {
      const data = await fetchJson(fetchImpl, `${CORE_BASE}/seasons/${season}/athletes/${playerId}`)
      name = data.displayName || data.fullName || `Player ${playerId}`
    }
  } catch {
    // Do not cache failures: a "Player N" placeholder would stick in
    // waiver-players.json and block retries on the next run. mapMove falls
    // back to the same placeholder for uncached ids.
    return `Player ${playerId}`
  }
  // Same guard for thin records with no usable name: leave uncached so a
  // later run can retry once ESPN fills the record in.
  if (name === `Player ${playerId}`) return name
  players[key] = name
  return name
}

async function fetchTeams(fetchImpl, url, env) {
  const data = await fetchJson(fetchImpl, `${url}?view=mTeam`, {
    headers: { Cookie: authCookie(env) },
  })
  const teams = Array.isArray(data.teams) ? data.teams : []
  const scoringPeriodId =
    Number.isInteger(data.scoringPeriodId) && data.scoringPeriodId > 0 ? data.scoringPeriodId : null
  return { teams, scoringPeriodId }
}

async function fetchMovesForPeriod(fetchImpl, url, env, period) {
  const filter = { transactions: { filterType: { value: MOVE_TYPES } } }
  const query = period != null ? `view=mTransactions2&scoringPeriodId=${period}` : 'view=mTransactions2'
  const data = await fetchJson(fetchImpl, `${url}?${query}`, {
    headers: {
      Cookie: authCookie(env),
      'X-Fantasy-Filter': JSON.stringify(filter),
    },
  })
  return Array.isArray(data.transactions) ? data.transactions : []
}

async function fetchMovesRaw(fetchImpl, url, env, maxPeriod) {
  if (!Number.isInteger(maxPeriod) || maxPeriod <= 0) {
    return fetchMovesForPeriod(fetchImpl, url, env, null)
  }
  const byId = new Map()
  for (let period = 1; period <= maxPeriod; period++) {
    const txs = await fetchMovesForPeriod(fetchImpl, url, env, period)
    for (const tx of txs) {
      const id = tx?.id ?? tx?.transactionId
      if (id != null) byId.set(String(id), tx)
    }
  }
  return [...byId.values()]
}

// Season year: Aug-Dec maps to the current calendar year, Jan-Jul to the
// prior one. Same convention as the power rankings and trade watcher.
export { defaultSeason }

export async function main(argv, fetchImpl = globalThis.fetch, paths = {}) {
  const args = parseArgs(argv)
  const env = resolveConfig()

  // League id and season default like the other generators; cookies are
  // always required because the league is private.
  env.LEAGUE_ID = env.LEAGUE_ID ?? '794521'
  env.LEAGUE_YEAR = String(env.LEAGUE_YEAR ?? defaultSeason())

  const required = ['ESPN_S2', 'SWID']
  for (const key of required) if (!env[key]) throw new Error(`Missing required config: ${key}`)

  const season = Number(env.LEAGUE_YEAR)
  const dataFile = paths.dataFile ?? env.WAIVERS_FILE ?? DATA_FILE
  const playersFile = paths.playersFile ?? PLAYERS_FILE
  const players = prunePlayers(loadPlayerCache(playersFile), season)

  const url = leagueUrl(env)
  const { teams, scoringPeriodId } = await fetchTeams(fetchImpl, url, env)
  const raw = await fetchMovesRaw(fetchImpl, url, env, scoringPeriodId)

  // Resolve every name first so no move ever shows a "Player N" placeholder.
  const kept = raw.filter(tx => KEPT_STATUSES.has(tx.status))
  const playerIds = new Set()
  for (const tx of kept)
    for (const item of Array.isArray(tx.items) ? tx.items : []) {
      const playerId = item.playerId ?? item.player?.id
      if (playerId && playerId !== -1) playerIds.add(playerId)
    }
  let unresolved = [...playerIds].filter(id => !players[`${season}:${id}`])
  while (unresolved.length > 0) {
    for (const id of unresolved.splice(0, 10)) {
      await resolvePlayerName(fetchImpl, season, id, players)
    }
  }

  const withNames = kept
    .map(tx => mapMove(tx, players, season))
    .filter(Boolean)
    .sort((a, b) => new Date(b.date ?? 0) - new Date(a.date ?? 0))

  // Merge every period's moves into the existing season ledger so prior
  // history survives even if ESPN returns empty or ages out an earlier period.
  // A quiet run (no transactions returned) leaves the ledger untouched.
  const previousMoves = loadPreviousMoves(dataFile, season) ?? []
  if (withNames.length === 0 && previousMoves.length > 0) {
    console.warn(
      `ESPN returned no waiver transactions for season ${season}; ` +
        `keeping the ${previousMoves.length} previously published moves.`
    )
  }
  const moves = mergeMoves(previousMoves, withNames)

  const movesByTeam = {}
  for (const move of moves) {
    if (move.status !== 'EXECUTED') continue
    movesByTeam[move.teamId] = (movesByTeam[move.teamId] ?? 0) + 1
  }

  const order = buildOrder(teams, movesByTeam)

  const output = {
    leagueId: String(env.LEAGUE_ID),
    season,
    updated: new Date().toISOString(),
    order,
    moves,
  }

  if (args.dryRun) {
    console.log(`[dry-run] season ${season}: ${order.length} teams, ${moves.length} moves`)
    console.log(JSON.stringify(output, null, 2))
    return 0
  }

  writeJsonAtomic(dataFile, output)
  writeJsonAtomic(playersFile, { season, updated: output.updated, players })
  console.log(
    `Wrote ${dataFile} (${order.length} teams, ${withNames.length} moves); ` +
      `cache holds ${Object.keys(players).length} names for ${season}.`
  )
  return 0
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  main(process.argv.slice(2))
    .then(code => process.exit(code))
    .catch(e => {
      console.error(e.message)
      process.exit(1)
    })
}
