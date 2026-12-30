import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildManagerOfTheYear,
  kickoffByWeek,
  ledgerMoves,
  readWeek,
  replayWeek,
  rosterDropMoves,
} from './generate-manager-of-the-year.mjs'

const starter = (playerId, points, lineupSlotId = 0) => ({ playerId, points, lineupSlotId, elig: [0] })
const move = (kind, adds, drops, date) => ({
  id: kind,
  kind,
  adds,
  drops,
  date,
  teamId: 1,
  inNames: ['Incoming'],
  outNames: ['Outgoing'],
})

test('kickoffs are the earliest known locking NFL game in each scoring period', () => {
  assert.deepEqual(
    kickoffByWeek({
      settings: {
        proTeams: [
          {
            proGamesByScoringPeriod: {
              1: [
                { date: 300, validForLocking: true },
                { date: 50, validForLocking: false },
              ],
            },
          },
          {
            proGamesByScoringPeriod: {
              1: [
                { date: 200, validForLocking: true },
                { date: 100, validForLocking: true, startTimeTBD: true },
              ],
            },
          },
        ],
      },
    }),
    { 1: 200 }
  )
})

test('ledger resolves legacy names only if unique, honors direct IDs, and ignores picks and proposals', () => {
  const waivers = {
    season: 2026,
    moves: [
      {
        id: 'w',
        date: '2026-09-10',
        status: 'EXECUTED',
        teamId: 1,
        adds: ['Shared Name'],
        addIds: [11],
        drops: ['Defense'],
      },
      { id: 'not-executed', status: 'PROPOSED' },
    ],
  }
  const trades = {
    season: 2026,
    trades: [
      {
        id: 'good',
        event: 'TRADE_ACCEPT',
        date: '2026-09-11',
        teams: [
          { teamId: 1, gives: ['Player One'] },
          { teamId: 2, gives: ['Player Two', 'Draft pick #67'] },
        ],
      },
      {
        id: 'ambiguous',
        event: 'TRADE_ACCEPT',
        date: '2026-09-11',
        teams: [
          { teamId: 1, gives: ['Shared Name'] },
          { teamId: 2, gives: ['Player Two'] },
        ],
      },
      { id: 'before-draft', event: 'TRADE_ACCEPT', date: '2026-07-01' },
      { id: 'not-accepted', event: 'TRADE_PROPOSAL' },
    ],
  }
  const result = ledgerMoves(
    waivers,
    trades,
    { season: 2026, players: { '2026:-16001': 'Defense', '2026:11': 'Shared Name' } },
    2026,
    Date.parse('2026-08-15'),
    [
      ['Shared Name', 12],
      ['Player One', 21],
      ['Player Two', 22],
    ]
  )
  assert.equal(result.unresolved, 1)
  assert.deepEqual(
    result.moves.map(({ id, adds, drops }) => [id, adds, drops]),
    [
      ['good', [22], [21]],
      ['good', [21], [22]],
      ['w', [11], [-16001]],
    ]
  )
  assert.deepEqual(ledgerMoves(waivers, trades, {}, 2027, null), { moves: [], unresolved: 0 })
})

test('replay nets competition over the same slot and reports starts separately', () => {
  const entries = [starter(1, 25), starter(2, 20, 20)]
  const players = new Map([...entries, starter(3, 10), starter(4, 15)].map(p => [p.playerId, p]))
  const args = { week: 2, kickoff: 200, teamId: 1, entries, players, slots: [0] }
  const result = replayWeek({ ...args, moves: [move('waiver', [1], [3], 150), move('trade', [2], [4], 100)] })
  assert.equal(result.ungraded, 0)
  assert.deepEqual(
    result.receipts.map(r => [r.kind, r.net, r.starts, r.starterPoints]),
    [
      ['waiver', 5, 1, 25],
      ['trade', 5, 0, 0],
    ]
  )
  const loss = replayWeek({
    ...args,
    moves: [move('trade', [1], [3], 100)],
    players: new Map(players).set(3, starter(3, 30)),
  })
  assert.equal(loss.receipts[0].net, -5)
})

test('a subsequent move ends a stint; missing outgoing stat records are not scored as zero', () => {
  const p = starter(2, 10)
  const args = { week: 2, kickoff: 200, teamId: 1, entries: [p], players: new Map([[2, p]]), slots: [0] }
  assert.deepEqual(replayWeek({ ...args, moves: [move('waiver', [2], [3], 100)] }), { receipts: [], ungraded: 1 })
  assert.deepEqual(replayWeek({ ...args, moves: [move('trade', [2], [1], 210), move('waiver', [1], [], 100)] }), {
    receipts: [],
    ungraded: 0,
  })
})

test('readWeek uses weekly actual splits, ignores projections, and carries bench and bye players', () => {
  const stats = appliedTotal => [{ statSourceId: 0, statSplitTypeId: 1, scoringPeriodId: 2, appliedTotal }]
  const roster = {
    teams: [
      {
        id: 1,
        roster: {
          entries: [
            { playerId: 1, lineupSlotId: 0, playerPoolEntry: { player: { eligibleSlots: [0, 20], stats: stats(12) } } },
            { playerId: 2, lineupSlotId: 20, playerPoolEntry: { player: { eligibleSlots: [0], stats: [] } } },
          ],
        },
      },
    ],
  }
  const week = readWeek(2, roster, [{ player: { id: 3, eligibleSlots: [0], stats: stats(18) } }])
  assert.deepEqual(week.teams.get(1), [starter(1, 12), starter(2, 0, 20)])
  assert.equal(week.players.get(3).points, 18)
  assert.equal(
    readWeek(2, roster, [{ id: 4, eligibleSlots: [0], stats: [{ ...stats(8)[0], statSourceId: 1 }] }]).players.has(4),
    false
  )
  const byePool = readWeek(2, roster, [
    { player: { id: 3, eligibleSlots: [0], stats: stats(18) } },
    { player: { id: 5, eligibleSlots: [0], stats: [{ ...stats(0)[0], statSourceId: 1 }] } },
  ])
  assert.equal(byePool.players.get(5).points, 0)
})

test('rosterDropMoves extracts executed drop-only ROSTER transactions and ends acquisition stints', () => {
  const drops = rosterDropMoves([
    {
      id: 'd1',
      type: 'ROSTER',
      status: 'EXECUTED',
      teamId: 1,
      processDate: 250,
      items: [{ type: 'DROP', playerId: 9 }],
    },
    {
      id: 'd1',
      type: 'ROSTER',
      status: 'EXECUTED',
      teamId: 1,
      processDate: 250,
      items: [{ type: 'DROP', playerId: 9 }],
    },
    {
      id: 'lineup',
      type: 'ROSTER',
      status: 'EXECUTED',
      teamId: 1,
      processDate: 250,
      items: [{ type: 'LINEUP', playerId: 9 }],
    },
    {
      id: 'waiver',
      type: 'WAIVER',
      status: 'EXECUTED',
      teamId: 1,
      processDate: 250,
      items: [{ type: 'DROP', playerId: 9 }],
    },
  ])
  assert.deepEqual(
    drops.map(m => [m.id, m.teamId, m.adds, m.drops]),
    [['d1', 1, [], [9]]]
  )
  const p = starter(2, 10)
  assert.deepEqual(
    replayWeek({
      week: 2,
      kickoff: 200,
      teamId: 1,
      entries: [p],
      players: new Map([[2, p]]),
      slots: [0],
      moves: [...drops, move('waiver', [9], [], 100)],
    }),
    { receipts: [], ungraded: 0 }
  )
})

function fixture() {
  const game = (matchupPeriodId, tier, homeId, awayId, home, away, winner) => ({
    matchupPeriodId,
    playoffTierType: tier,
    winner,
    home: { teamId: homeId, totalPoints: home },
    away: { teamId: awayId, totalPoints: away },
  })
  const a = starter(10, 150)
  const b = starter(20, 140)
  const bench = starter(21, 180, 20)
  return {
    season: 2026,
    throughPeriod: 3,
    verified: true,
    unresolved: 0,
    league: {
      teams: [1, 2, 4, 5].map(id => ({ id })),
      settings: {
        rosterSettings: { lineupSlotCounts: { 0: 1 } },
        scheduleSettings: { matchupPeriods: { 1: [1], 2: [2, 3] } },
      },
      schedule: [
        game(1, 'NONE', 1, 2, 150, 140, 'HOME'),
        game(2, 'WINNERS_BRACKET', 4, 5, 115, 110, 'HOME'),
        game(2, 'LOSERS_CONSOLATION_LADDER', 1, 2, 100, 95, 'HOME'),
      ],
    },
    starts: { 1: 200, 2: 400 },
    weeks: new Map([
      [
        1,
        {
          teams: new Map([
            [1, [a]],
            [2, [b, bench]],
          ]),
          players: new Map([
            [10, a],
            [20, b],
            [21, bench],
          ]),
        },
      ],
    ]),
    moves: [move('waiver', [10], [], 100)],
  }
}

test('playoff bonuses apply only to the winners bracket, but a non-playoff manager can win', () => {
  const result = buildManagerOfTheYear(fixture())
  const [first, second, ...rest] = result.rows
  assert.equal(result.finished, true)
  assert.deepEqual(result.winners, ['GM'])
  assert.equal(first.efficiency, 1)
  assert.equal(first.perfect, 1)
  assert.equal(first.flips, 1)
  assert.equal(first.playoffs, false)
  assert.equal(first.score, 4.25)
  assert.equal(second.owner, 'AN')
  assert.equal(second.efficiency, null)
  assert.equal(second.score, 3.5) // berth + championship win
  assert.equal(rest.find(r => r.owner === 'DM').avoidable, 1)
  assert.equal(rest.find(r => r.owner === 'DM').efficiency, 0.778)
})

test('incomplete move or lineup coverage withholds scores and awards; unfinished brackets withhold only awards', () => {
  const args = fixture()
  for (const patch of [{ verified: false }, { unresolved: 1 }, { weeks: new Map() }]) {
    const result = buildManagerOfTheYear({ ...args, ...patch })
    assert.equal(result.complete, false)
    assert.ok(result.rows.every(r => r.score === null))
    assert.deepEqual(result.winners, [])
  }
  const live = buildManagerOfTheYear({ ...args, throughPeriod: 2 })
  assert.equal(live.complete, true)
  assert.equal(live.finished, false)
  assert.deepEqual(live.winners, [])
})
