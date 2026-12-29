import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  candidateSwapsForTeam,
  compareSwapImpact,
  computeSeasonWhatIfs,
  computeStandings,
  DEFAULT_WINDOW,
  evaluateSwap,
  extractPlayerStats,
  FINISH_RANK,
  fmtRecordDelta,
  fmtRecordDeltaLong,
  renderPageContent,
  selectTopWhatIfs,
  simulateBracket,
  weekSwapDelta,
} from './generate-draft-what-if.mjs'

const STANDARD_SLOTS = [0, 2, 2, 4, 4, 6, 16, 17, 23]

test('candidateSwapsForTeam enforces sliding window and excludes keepers and own picks', () => {
  assert.equal(DEFAULT_WINDOW, 6)
  const picks = [
    { overallPickNumber: 1, roundId: 1, roundPickNumber: 1, teamId: 1, playerId: 101, keeper: false },
    { overallPickNumber: 2, roundId: 1, roundPickNumber: 2, teamId: 2, playerId: 102, keeper: false },
    { overallPickNumber: 5, roundId: 1, roundPickNumber: 5, teamId: 3, playerId: 105, keeper: true },
    { overallPickNumber: 10, roundId: 1, roundPickNumber: 10, teamId: 4, playerId: 110, keeper: false },
    { overallPickNumber: 11, roundId: 2, roundPickNumber: 1, teamId: 4, playerId: 111, keeper: false },
    { overallPickNumber: 12, roundId: 2, roundPickNumber: 2, teamId: 5, playerId: 112, keeper: false },
    { overallPickNumber: 13, roundId: 2, roundPickNumber: 3, teamId: 1, playerId: 113, keeper: true },
  ]

  // Team 1 pick #1: sliding window of 10 covers #2..#11, skips keeper #5, includes #2, #10, #11 (crosses round boundary)
  // Team 1 pick #13 is a keeper so it is excluded on the drafted side.
  const swapsT1 = candidateSwapsForTeam(1, picks, { windowSize: 10, excludeKeepers: true })
  assert.deepEqual(
    swapsT1.map(s => [s.draftedPick.overallPickNumber, s.candPick.overallPickNumber]),
    [
      [1, 2],
      [1, 10],
      [1, 11],
    ]
  )

  // Team 4 holds back-to-back picks #10 and #11; pick #10 must not suggest its own pick #11.
  const swapsT4 = candidateSwapsForTeam(4, picks, { windowSize: 10, excludeKeepers: true })
  assert.deepEqual(
    swapsT4.map(s => [s.draftedPick.overallPickNumber, s.candPick.overallPickNumber]),
    [
      [10, 12],
      [11, 12],
    ]
  )
})

test('weekSwapDelta respects roster context and avoids duplicating already-rostered players', () => {
  // Team already has an elite QB (28 pts) and drafted a backup QB (12 pts).
  // Passing on another QB who scored 25 pts should yield 0 lineup gain (28 still starts!).
  const roster = [
    { playerId: 1, points: 28, elig: [0] },
    { playerId: 2, points: 12, elig: [0] },
    { playerId: 3, points: 10, elig: [2, 23] },
    { playerId: 4, points: 8, elig: [2, 23] },
    { playerId: 5, points: 14, elig: [4, 23] },
    { playerId: 6, points: 11, elig: [4, 23] },
    { playerId: 7, points: 7, elig: [4, 23] }, // current FLEX
    { playerId: 8, points: 6, elig: [6, 23] },
  ]

  const candQB = { playerId: 20, elig: [0], weeks: { 1: 25 } }
  const qbSwap = weekSwapDelta(roster, 2, candQB, 1, STANDARD_SLOTS)
  assert.equal(qbSwap.delta, 0)

  // Swapping backup QB (2) for an RB who scores 22 pts replaces the 7-pt FLEX -> +15.0
  const candRB = { playerId: 21, elig: [2, 23], weeks: { 1: 22 } }
  const rbSwap = weekSwapDelta(roster, 2, candRB, 1, STANDARD_SLOTS)
  assert.equal(rbSwap.delta, 15)

  // Swapping out the starting elite QB (1) for a 20-pt QB gives negative delta (-8)
  const worseQB = { playerId: 22, elig: [0], weeks: { 1: 20 } }
  const negSwap = weekSwapDelta(roster, 1, worseQB, 1, STANDARD_SLOTS)
  assert.equal(negSwap.delta, -8)

  // If candidate is already on the roster later in the season (e.g. via trade), do not duplicate them.
  const alreadyOwned = { playerId: 5, elig: [4, 23], weeks: { 1: 14 } }
  const dupSwap = weekSwapDelta(roster, 2, alreadyOwned, 1, STANDARD_SLOTS)
  assert.equal(dupSwap.delta, 0)
})

test('extractPlayerStats filters strictly to requested season actual weekly splits', () => {
  const kona = {
    players: [
      {
        id: 42,
        player: {
          fullName: 'Test Player',
          defaultPositionId: 2,
          eligibleSlots: [2, 23, 20, 21],
          stats: [
            { seasonId: 2025, statSourceId: 0, statSplitTypeId: 1, scoringPeriodId: 1, appliedTotal: 99 },
            { seasonId: 2026, statSourceId: 1, statSplitTypeId: 1, scoringPeriodId: 1, appliedTotal: 18 },
            { seasonId: 2026, statSourceId: 0, statSplitTypeId: 0, scoringPeriodId: 0, appliedTotal: 250 },
            { seasonId: 2026, statSourceId: 0, statSplitTypeId: 1, scoringPeriodId: 1, appliedTotal: 14.4 },
            { seasonId: 2026, statSourceId: 0, statSplitTypeId: 1, scoringPeriodId: 2, appliedTotal: 21.1 },
          ],
        },
      },
    ],
  }
  const stats = extractPlayerStats(kona, 2026, { '2026:42': { name: 'Test Player', pos: 'RB', pro: 'DET' } })
  const p = stats.get(42)
  assert.equal(p.name, 'Test Player')
  assert.equal(p.pos, 'RB')
  assert.equal(p.pro, 'DET')
  assert.deepEqual(p.elig, [2, 23])
  assert.deepEqual(p.weeks, { 1: 14.4, 2: 21.1 })
})

test('simulateBracket runs standard 6-team bracket through decided and pending rounds', () => {
  const standings = [
    { teamId: 1, seed: 1, madePlayoffs: true, wins: 10, losses: 3, ties: 0, pf: 1600 },
    { teamId: 2, seed: 2, madePlayoffs: true, wins: 9, losses: 4, ties: 0, pf: 1550 },
    { teamId: 3, seed: 3, madePlayoffs: true, wins: 8, losses: 5, ties: 0, pf: 1500 },
    { teamId: 4, seed: 4, madePlayoffs: true, wins: 8, losses: 5, ties: 0, pf: 1480 },
    { teamId: 5, seed: 5, madePlayoffs: true, wins: 7, losses: 6, ties: 0, pf: 1460 },
    { teamId: 6, seed: 6, madePlayoffs: true, wins: 6, losses: 7, ties: 0, pf: 1440 },
    { teamId: 7, seed: 7, madePlayoffs: false, wins: 5, losses: 8, ties: 0, pf: 1400 },
  ]
  const scores = new Map([
    [
      14,
      new Map([
        [1, 130],
        [2, 110],
        [3, 95],
        [4, 120],
        [5, 140], // #5 upsets #4 -> plays #1 in SF
        [6, 150], // #6 upsets #3 -> plays #2 in SF
      ]),
    ],
    [
      15,
      new Map([
        [1, 135], // #1 beats #5
        [2, 105], // #2 beats #6
        [5, 110],
        [6, 100],
      ]),
    ],
    [
      16,
      new Map([
        [1, 112],
        [2, 128], // #2 wins championship
      ]),
    ],
  ])

  // Pending championship (W14-15 decided, W16 pending)
  const pending = simulateBracket({
    standings,
    teamWeekScores: scores,
    regWeeks: 13,
    decidedPlayoffWeeks: [14, 15],
    pendingPlayoffWeeks: [16],
    playoffTeamCount: 6,
  })
  assert.equal(pending.get(1).finish, 'final_pending')
  assert.equal(pending.get(2).finish, 'final_pending')
  assert.equal(pending.get(5).finish, 'sf')
  assert.equal(pending.get(6).finish, 'sf')
  assert.equal(pending.get(3).finish, 'qf')
  assert.equal(pending.get(4).finish, 'qf')
  assert.equal(pending.get(7).finish, 'missed')
  assert.equal(pending.get(1).matches[0].result, 'BYE')
  assert.equal(pending.get(1).matches[2].result, 'PENDING')

  // Decided championship (W14-16 decided)
  const complete = simulateBracket({
    standings,
    teamWeekScores: scores,
    regWeeks: 13,
    decidedPlayoffWeeks: [14, 15, 16],
    pendingPlayoffWeeks: [],
    playoffTeamCount: 6,
  })
  assert.equal(complete.get(2).finish, 'champion')
  assert.equal(complete.get(2).finishRank, FINISH_RANK.champion)
  assert.equal(complete.get(1).finish, 'runner_up')
  assert.equal(complete.get(1).finishRank, FINISH_RANK.runner_up)
})

test('selectTopWhatIfs limits to 2 with distinct drafted picks and distinct candidates', () => {
  const mk = (overall, candId, regNet) => ({
    drafted: { overallPickNumber: overall },
    passedOn: { playerId: candId },
    regNetPtsExact: regNet,
    playoffImpact: { winsAdded: 0, actualFinishRank: 0, hypFinishRank: 0 },
  })
  const swaps = [
    mk(10, 500, 120),
    mk(10, 501, 115), // same drafted pick -> skipped
    mk(12, 500, 110), // same candidate -> skipped
    mk(15, 502, 90), // distinct drafted & candidate -> kept as #2
    mk(18, 503, 80), // beyond limit 2 -> skipped
    mk(20, 504, -10), // negative -> skipped
  ]
  const top = selectTopWhatIfs(swaps, 2)
  assert.deepEqual(
    top.map(s => [s.drafted.overallPickNumber, s.passedOn.playerId]),
    [
      [10, 500],
      [15, 502],
    ]
  )
})

test('selectTopWhatIfs prioritizes deeper playoff runs even with negative regular-season PF', () => {
  const mk = (pick, regNetPtsExact, hypFinishRank) => ({
    drafted: { overallPickNumber: pick },
    passedOn: { playerId: 500 + pick },
    regNetPtsExact,
    playoffImpact: { winsAdded: 0, actualFinishRank: 1, hypFinishRank },
  })
  const finalists = mk(3, -10, 3)
  const semifinalists = mk(2, 50, 2)
  assert.deepEqual(selectTopWhatIfs([mk(1, 120, 1), semifinalists, finalists], 2), [finalists, semifinalists])
})

test('end-to-end computeSeasonWhatIfs flips playoff berth, simulates bracket, and renders HTML', () => {
  // Minimal 8-team, 2-week regular season + 2-week playoff (W3 QF, W4 SF) fixture
  // Team 7 misses playoffs at 0-2 (#7) unless they swap their bust RB (701) for stud RB (801) taken 2 picks later.
  const teamIds = [1, 2, 4, 5, 7, 8, 9, 10]
  const teams = teamIds.map(id => ({ id, name: `Team ${id}` }))
  const picks = [
    { overallPickNumber: 1, roundId: 1, roundPickNumber: 1, teamId: 1, playerId: 101, keeper: false },
    { overallPickNumber: 2, roundId: 1, roundPickNumber: 2, teamId: 2, playerId: 201, keeper: false },
    { overallPickNumber: 3, roundId: 1, roundPickNumber: 3, teamId: 4, playerId: 401, keeper: false },
    { overallPickNumber: 4, roundId: 1, roundPickNumber: 4, teamId: 5, playerId: 501, keeper: false },
    { overallPickNumber: 5, roundId: 1, roundPickNumber: 5, teamId: 7, playerId: 701, keeper: false },
    { overallPickNumber: 6, roundId: 1, roundPickNumber: 6, teamId: 8, playerId: 801, keeper: false },
    { overallPickNumber: 7, roundId: 1, roundPickNumber: 7, teamId: 9, playerId: 901, keeper: false },
    { overallPickNumber: 8, roundId: 1, roundPickNumber: 8, teamId: 10, playerId: 1001, keeper: true },
  ]
  const schedule = [
    // W1 reg
    {
      matchupPeriodId: 1,
      playoffTierType: 'NONE',
      winner: 'HOME',
      home: { teamId: 1, totalPoints: 120 },
      away: { teamId: 7, totalPoints: 110 },
    },
    {
      matchupPeriodId: 1,
      playoffTierType: 'NONE',
      winner: 'HOME',
      home: { teamId: 2, totalPoints: 115 },
      away: { teamId: 8, totalPoints: 100 },
    },
    {
      matchupPeriodId: 1,
      playoffTierType: 'NONE',
      winner: 'HOME',
      home: { teamId: 4, totalPoints: 112 },
      away: { teamId: 9, totalPoints: 95 },
    },
    {
      matchupPeriodId: 1,
      playoffTierType: 'NONE',
      winner: 'HOME',
      home: { teamId: 5, totalPoints: 108 },
      away: { teamId: 10, totalPoints: 90 },
    },
    // W2 reg
    {
      matchupPeriodId: 2,
      playoffTierType: 'NONE',
      winner: 'AWAY',
      home: { teamId: 7, totalPoints: 105 },
      away: { teamId: 2, totalPoints: 112 },
    },
    {
      matchupPeriodId: 2,
      playoffTierType: 'NONE',
      winner: 'HOME',
      home: { teamId: 1, totalPoints: 118 },
      away: { teamId: 4, totalPoints: 100 },
    },
    {
      matchupPeriodId: 2,
      playoffTierType: 'NONE',
      winner: 'HOME',
      home: { teamId: 8, totalPoints: 110 },
      away: { teamId: 5, totalPoints: 99 },
    },
    {
      matchupPeriodId: 2,
      playoffTierType: 'NONE',
      winner: 'HOME',
      home: { teamId: 9, totalPoints: 104 },
      away: { teamId: 10, totalPoints: 88 },
    },
    // W3 QF (decided)
    {
      matchupPeriodId: 3,
      playoffTierType: 'WINNERS_BRACKET',
      winner: 'UNDECIDED',
      home: { teamId: 1, totalPoints: 125 },
    },
    {
      matchupPeriodId: 3,
      playoffTierType: 'WINNERS_BRACKET',
      winner: 'UNDECIDED',
      home: { teamId: 2, totalPoints: 120 },
    },
    {
      matchupPeriodId: 3,
      playoffTierType: 'WINNERS_BRACKET',
      winner: 'HOME',
      home: { teamId: 4, totalPoints: 115 },
      away: { teamId: 5, totalPoints: 100 },
    },
    {
      matchupPeriodId: 3,
      playoffTierType: 'WINNERS_BRACKET',
      winner: 'HOME',
      home: { teamId: 8, totalPoints: 118 },
      away: { teamId: 9, totalPoints: 90 },
    },
    {
      matchupPeriodId: 3,
      playoffTierType: 'LOSERS_CONSOLATION_LADDER',
      winner: 'HOME',
      home: { teamId: 7, totalPoints: 110 },
      away: { teamId: 10, totalPoints: 85 },
    },
    // W4 SF (decided)
    {
      matchupPeriodId: 4,
      playoffTierType: 'WINNERS_BRACKET',
      winner: 'HOME',
      home: { teamId: 1, totalPoints: 130 },
      away: { teamId: 4, totalPoints: 105 },
    },
    {
      matchupPeriodId: 4,
      playoffTierType: 'WINNERS_BRACKET',
      winner: 'HOME',
      home: { teamId: 2, totalPoints: 115 },
      away: { teamId: 8, totalPoints: 110 },
    },
    {
      matchupPeriodId: 4,
      playoffTierType: 'LOSERS_CONSOLATION_LADDER',
      winner: 'HOME',
      home: { teamId: 7, totalPoints: 105 },
      away: { teamId: 9, totalPoints: 95 },
    },
    {
      matchupPeriodId: 4,
      playoffTierType: 'LOSERS_CONSOLATION_LADDER',
      winner: 'HOME',
      home: { teamId: 5, totalPoints: 100 },
      away: { teamId: 10, totalPoints: 80 },
    },
  ]
  const league = {
    settings: {
      rosterSettings: { lineupSlotCounts: { 2: 1 } },
      scheduleSettings: { matchupPeriodCount: 2, playoffTeamCount: 6 },
    },
    teams,
    draftDetail: { picks },
    schedule,
  }
  const mkPlayer = (id, name, scores) => ({
    id,
    player: {
      fullName: name,
      defaultPositionId: 2,
      eligibleSlots: [2, 23],
      stats: Object.entries(scores).map(([w, pts]) => ({
        seasonId: 2026,
        statSourceId: 0,
        statSplitTypeId: 1,
        scoringPeriodId: Number(w),
        appliedTotal: pts,
      })),
    },
  })
  const kona = {
    players: [
      mkPlayer(101, 'P1', { 1: 10, 2: 10, 3: 10, 4: 10 }),
      mkPlayer(201, 'P2', { 1: 10, 2: 10, 3: 10, 4: 10 }),
      mkPlayer(401, 'P4', { 1: 10, 2: 10, 3: 10, 4: 10 }),
      mkPlayer(501, 'P5', { 1: 10, 2: 10, 3: 10, 4: 10 }),
      mkPlayer(701, 'Bust RB', { 1: 4, 2: 5, 3: 6, 4: 5 }),
      mkPlayer(801, 'Stud RB', { 1: 20, 2: 20, 3: 25, 4: 35 }),
      mkPlayer(901, 'Ok RB', { 1: 8, 2: 8, 3: 8, 4: 8 }),
      mkPlayer(1001, 'Keeper RB', { 1: 40, 2: 40, 3: 40, 4: 40 }), // keeper -> must be excluded!
    ],
  }

  const rostersByWeek = new Map()
  for (const w of [1, 2, 3, 4]) {
    const rw = {}
    for (const p of picks) {
      const k = kona.players.find(x => x.id === p.playerId)
      const pts = k.player.stats.find(s => s.scoringPeriodId === w).appliedTotal
      rw[p.teamId] = [{ playerId: p.playerId, points: pts, lineupSlotId: 2, elig: [2, 23] }]
    }
    rostersByWeek.set(w, rw)
  }

  const data = computeSeasonWhatIfs({ season: 2026, league, kona, rostersByWeek, windowSize: 10, limit: 2 })
  const t7 = data.owners.find(o => o.teamId === 7)
  assert.equal(t7.actual.madePlayoffs, false)
  assert.equal(t7.whatIfs[0].passedOn.name, 'Stud RB') // Keeper RB (1001) was properly excluded!
  assert.equal(t7.whatIfs[0].regNetPts, 31) // (20-4) + (20-5)
  assert.equal(t7.whatIfs[0].playoffImpact.madePlayoffsFlip, true)
  assert.equal(t7.whatIfs[0].playoffImpact.winsAdded, 2) // flips both W1 and W2!
  assert.equal(t7.whatIfs[0].playoffImpact.hypMadePlayoffs, true)
  assert.ok(t7.whatIfs[0].playoffImpact.hypMatches.length >= 2)

  // Team 8 loses its actual W2 win against team 5 once Stud RB moves to team 7.
  // That changes the playoff bracket even though team 7 played neither team that week.
  const w2 = rostersByWeek.get(2)
  const originalW2 = w2[8]
  w2[8] = []
  const withoutHolder = computeSeasonWhatIfs({ season: 2026, league, kona, rostersByWeek, windowSize: 10, limit: 2 })
  assert.notEqual(
    t7.whatIfs[0].playoffImpact.hypMatches.find(m => m.round === 'Semifinal').oppTeamId,
    withoutHolder.owners
      .find(o => o.teamId === 7)
      .whatIfs[0].playoffImpact.hypMatches.find(m => m.round === 'Semifinal').oppTeamId
  )
  w2[8] = originalW2

  const semifinal = t7.whatIfs[0].playoffImpact.hypMatches.find(m => m.round === 'Semifinal')
  // Put Stud RB on the actual semifinal opponent, not on the team that drafted him.
  const w4 = rostersByWeek.get(4)
  const opponentRoster = w4[semifinal.oppTeamId]
  const backup = opponentRoster[0].points
  w4[semifinal.oppTeamId] = [...opponentRoster, ...w4[8]]
  w4[8] = []
  const relocated = computeSeasonWhatIfs({ season: 2026, league, kona, rostersByWeek, windowSize: 10, limit: 2 })
  const replayed = relocated.owners.find(o => o.teamId === 7).whatIfs[0].playoffImpact.hypMatches
  assert.equal(replayed.find(m => m.round === 'Semifinal').oppScore, semifinal.oppScore - (35 - backup))

  const html = renderPageContent(data)
  assert.match(html, /Playoff swing highlights/)
  assert.match(html, /Stud RB/)
  assert.doesNotMatch(html, /Keeper RB/)
  assert.match(html, /\.\/drafts\.html#draft-2026/)
})

test('computeStandings breaks record ties by PF descending', () => {
  const games = [
    { week: 1, homeId: 1, awayId: 2, homeScore: 100, awayScore: 90 },
    { week: 1, homeId: 3, awayId: 4, homeScore: 120, awayScore: 80 },
  ]
  const standings = computeStandings([1, 2, 3, 4], games, 2)
  assert.deepEqual(
    standings.map(r => r.teamId),
    [3, 1, 2, 4]
  )
  assert.equal(standings[0].seed, 1)
  assert.equal(standings[0].madePlayoffs, true)
  assert.equal(standings[2].madePlayoffs, false)
})

test('evaluateSwap records exact tie flips with explicit tie delta instead of fractional wins', () => {
  const teamIds = [1, 2]
  const teamMeta = {
    1: { teamId: 1, owner: 'GM', name: 'Team 1' },
    2: { teamId: 2, owner: 'DM', name: 'Team 2' },
  }
  const regGames = [{ week: 1, homeId: 1, awayId: 2, homeScore: 100, awayScore: 110, winner: 'AWAY' }]
  const teamWeekScores = new Map([
    [
      1,
      new Map([
        [1, 100],
        [2, 110],
      ]),
    ],
  ])
  const actualStandings = computeStandings(teamIds, regGames, 6)
  const actualBracket = simulateBracket({
    standings: actualStandings,
    teamWeekScores,
    regWeeks: 1,
    playoffTeamCount: 6,
  })
  const rostersByWeek = new Map([[1, { 1: [{ playerId: 10, points: 5, lineupSlotId: 2, elig: [2] }] }]])
  const playerStats = new Map([
    [10, { playerId: 10, name: 'Old', pos: 'RB', pro: 'DET', elig: [2], weeks: { 1: 5 } }],
    [11, { playerId: 11, name: 'New', pos: 'RB', pro: 'BUF', elig: [2], weeks: { 1: 15 } }],
  ])
  const args = {
    teamId: 1,
    draftedPick: { overallPickNumber: 1, roundId: 1, roundPickNumber: 1, teamId: 1, playerId: 10, keeper: false },
    candPick: { overallPickNumber: 2, roundId: 1, roundPickNumber: 2, teamId: 2, playerId: 11, keeper: false },
    rostersByWeek,
    playerStats,
    slots: [2],
    regWeeks: 1,
    decidedPlayoffWeeks: [],
    pendingPlayoffWeeks: [],
    regGames,
    teamWeekScores,
    actualStandings,
    actualBracket,
    teamIds,
    playoffTeamCount: 6,
    teamMeta,
  }
  const res = evaluateSwap(args)
  assert.equal(res.flippedGames.length, 1)
  assert.equal(res.flippedGames[0].from, 'L')
  assert.equal(res.flippedGames[0].to, 'T')
  assert.equal(res.playoffImpact.winsAdded, 0)
  assert.equal(res.playoffImpact.tiesAdded, 1)
  assert.equal(res.playoffImpact.hypRecord, '0-0-1')
  assert.equal(fmtRecordDelta(0, 1), '+1 T')
  assert.equal(fmtRecordDelta(0, 1, { includeUnit: false }), '+1 T')
  assert.equal(fmtRecordDelta(1, 1), '+1 W, +1 T')
  assert.equal(fmtRecordDeltaLong(0, 1), '+1 tie')
  assert.equal(fmtRecordDeltaLong(1, 1), '+1 win, +1 tie')

  rostersByWeek.get(1)[2] = [
    { playerId: 11, points: 15, elig: [2] },
    { playerId: 12, points: 8, elig: [2] },
  ]
  const againstHolder = evaluateSwap(args)
  assert.equal(againstHolder.playoffImpact.hypRecord, '1-0')
  assert.equal(againstHolder.flippedGames[0].oppScore, 110)
  assert.equal(againstHolder.flippedGames[0].hypOppScore, 103)
  assert.equal(againstHolder.weekly[0].hypOppScore, 103)
})

test('compareSwapImpact sorts by playoff impact, then wins added, then net PF', () => {
  const mk = (actualRank, hypRank, madeFlip, winEquiv, regNet) => ({
    regNetPtsExact: regNet,
    regNetPts: regNet,
    playoffImpact: {
      actualFinishRank: actualRank,
      hypFinishRank: hypRank,
      madePlayoffsFlip: madeFlip,
      actualHadBye: false,
      hypHadBye: false,
      hypMadePlayoffs: hypRank > 0,
      winEquivAdded: winEquiv,
      winsAdded: Math.floor(winEquiv),
    },
  })
  const items = [
    { id: 'pfLow', s: mk(3, 3, false, 0, 100) },
    { id: 'pfHigh', s: mk(0, 0, false, 0, 130) },
    { id: 'tie', s: mk(2, 2, false, 0.5, 150) },
    { id: 'oneWin', s: mk(0, 0, false, 1, 80) },
    { id: 'twoWins', s: mk(2, 2, false, 2, 140) },
    { id: 'madeQF', s: mk(0, 1, true, 3, 120) },
    { id: 'madeSF', s: mk(0, 2, true, 2, 105) },
    { id: 'champRun', s: mk(1, 3, false, 0, 140) },
  ]
  items.sort((a, b) => compareSwapImpact(a.s, b.s))
  assert.deepEqual(
    items.map(x => x.id),
    ['champRun', 'madeSF', 'madeQF', 'twoWins', 'oneWin', 'tie', 'pfHigh', 'pfLow']
  )
})
