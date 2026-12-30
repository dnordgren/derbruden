import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  boardCellHtml,
  buildBoard,
  dslNflTeamId,
  formatPickSummary,
  isFilledPick,
  pickRoundLabel,
  picksByOwner,
  positionClass,
  slotOrder,
  seasonRange,
} from './generate-drafts.js'
import { escapeHtml } from './lib/html.mjs'

test('pickRoundLabel formats round and pick number', () => {
  assert.equal(pickRoundLabel({ roundId: 3, roundPickNumber: 6 }), 'R3P6')
})

test('formatPickSummary matches the site format', () => {
  const pick = { roundId: 3, roundPickNumber: 6, overallPickNumber: 52, playerId: 1, keeper: false }
  const info = { name: 'Joe Johnson', pos: 'RB', pro: 'ATL' }
  assert.equal(formatPickSummary(pick, info), 'R3P6 (52 overall): Joe Johnson (RB, ATL)')
})

test('formatPickSummary flags keepers and missing positions', () => {
  const pick = { roundId: 1, roundPickNumber: 1, overallPickNumber: 1, playerId: 2, keeper: true }
  assert.equal(formatPickSummary(pick, { name: 'Star', pos: '', pro: 'KC' }), 'R1P1 (1 overall): Star (KC) (keeper)')
})

test('formatPickSummary handles picks without a player', () => {
  const pick = { roundId: 10, roundPickNumber: 4, overallPickNumber: 124, keeper: false }
  assert.equal(formatPickSummary(pick), 'R10P4 (124 overall): no player')
})

test('escapeHtml neutralizes markup in player names', () => {
  assert.equal(escapeHtml("Le'Veon <Bell> & Co"), "Le'Veon &lt;Bell&gt; &amp; Co")
})

test('picksByOwner groups and sorts by overall pick', () => {
  const picks = [
    { teamId: 9, overallPickNumber: 30 },
    { teamId: 2, overallPickNumber: 1 },
    { teamId: 9, overallPickNumber: 11 },
  ]
  const grouped = picksByOwner(picks)
  assert.deepEqual(
    grouped[9].map(p => p.overallPickNumber),
    [11, 30]
  )
  assert.equal(grouped[2].length, 1)
})

test('seasonRange lists seasons newest first', () => {
  assert.deepEqual(seasonRange(2018, 2021), [2021, 2020, 2019, 2018])
})

test('dslNflTeamId decodes D/ST player ids', () => {
  assert.equal(dslNflTeamId(-16030), 30)
  assert.equal(dslNflTeamId(-1), null)
  assert.equal(dslNflTeamId(4362628), null)
})

test('isFilledPick rejects pre-draft placeholder slots', () => {
  assert.equal(isFilledPick({ playerId: -1 }), false)
  assert.equal(isFilledPick({ playerId: 0 }), false)
  assert.equal(isFilledPick({ playerId: 4362628 }), true)
  assert.equal(isFilledPick({ playerId: -16030 }), true)
})

test('slotOrder follows first-round overall pick order', () => {
  const picks = [
    { roundId: 2, teamId: 4, overallPickNumber: 11 },
    { roundId: 1, teamId: 9, overallPickNumber: 2 },
    { roundId: 1, teamId: 2, overallPickNumber: 1 },
    { roundId: 1, teamId: 8, overallPickNumber: 3 },
  ]
  assert.deepEqual(slotOrder(picks), [2, 9, 8])
})

test('buildBoard groups picks by round and team, sorting traded picks', () => {
  const picks = [
    { roundId: 1, teamId: 2, overallPickNumber: 1 },
    { roundId: 2, teamId: 9, overallPickNumber: 12 },
    { roundId: 2, teamId: 2, overallPickNumber: 11 },
    { roundId: 2, teamId: 2, overallPickNumber: 14 },
  ]
  const board = buildBoard(picks)
  assert.deepEqual(board.order, [2])
  assert.deepEqual(
    board.rounds[0][2].map(p => p.overallPickNumber),
    [1]
  )
  assert.deepEqual(
    board.rounds[1][2].map(p => p.overallPickNumber),
    [11, 14]
  )
  assert.deepEqual(
    board.rounds[1][9].map(p => p.overallPickNumber),
    [12]
  )
})

test('positionClass maps positions to board colors', () => {
  assert.equal(positionClass('QB'), 'qb')
  assert.equal(positionClass('TE'), 'te')
  assert.equal(positionClass('K'), 'k')
  assert.equal(positionClass('D/ST'), 'dst')
  assert.equal(positionClass('RB'), 'skill')
  assert.equal(positionClass('WR'), 'skill')
  assert.equal(positionClass(''), 'unknown')
})

test('boardCellHtml wraps picks in one cell-picks column', () => {
  const cache = {
    players: {
      '2025:1': { name: 'Puka Nacua', pos: 'WR', pro: 'LAR' },
      '2025:2': { name: 'Stefon Diggs', pos: 'WR', pro: 'NE' },
    },
  }
  const cell = boardCellHtml(
    [
      { playerId: 1, keeper: true },
      { playerId: 2, keeper: false },
    ],
    cache,
    2025
  )
  assert.match(cell, /^<td class="board-cell"><div class="cell-picks">/)
  assert.equal((cell.match(/class="pick /g) || []).length, 2)
  assert.match(cell, /Puka Nacua/)
  assert.match(cell, /Stefon Diggs/)
})

test('boardCellHtml leaves empty cells empty', () => {
  assert.equal(boardCellHtml([], { players: {} }, 2025), '<td class="board-cell"></td>')
})
