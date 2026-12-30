// This page always has the published sit/start data as a fallback, including
// seasons predating the award. It never estimates a perfect flip from a count.
;(async () => {
  const el = id => document.getElementById(id)
  const select = el('moty-season')
  const status = el('moty-status')
  const leaderboard = el('moty-leaderboard')
  const receipts = el('moty-receipts')
  const defaultFormula = el('moty-formula').textContent.trim()
  const get = async file => {
    const response = await fetch(`./static/data/${file}.json`)
    if (!response.ok) throw new Error(`Couldn't load ${file}`)
    return response.json()
  }
  const num = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
  const format = value => (value == null ? '—' : num.format(value))
  const pct = value => (value == null ? '—' : `${(value * 100).toFixed(1)}%`)
  const signed = value => (value > 0 ? `+${format(value)}` : format(value))
  function node(tag, value, cls) {
    const e = document.createElement(tag)
    if (value != null) e.textContent = value
    if (cls) e.className = cls
    return e
  }

  const [awards, sit, race, draft] = await Promise.all([
    get('manager-of-the-year').catch(() => ({ seasons: {} })),
    get('sit-start').catch(() => null),
    get('playoff-race').catch(() => null),
    get('draft-what-if').catch(() => null),
  ])
  const seasons = [...new Set([...Object.keys(awards.seasons ?? {}).map(Number), ...(sit?.seasons ?? [])])].sort(
    (a, b) => b - a
  )
  if (!seasons.length) {
    status.textContent = 'Manager of the Year data is unavailable. Try refreshing the page.'
    return
  }

  function preview(season) {
    const clinched = race?.season === season ? new Set(race.clinchedTeamIds) : new Set()
    const decided = race?.season === season ? new Set([...clinched, ...(race.eliminatedTeamIds ?? [])]) : new Set()
    const lineup = sit?.managerWinsAdded?.details ?? []
    return (sit?.perSeason?.[season]?.rows ?? [])
      .map(r => ({
        ...r,
        perfect: r.perfectWeeks,
        playoffs: decided.has(r.teamId) ? clinched.has(r.teamId) : null,
        lineup: lineup.filter(e => e.season === season && e.owner === r.owner),
      }))
      .sort((a, b) => b.perfect - a.perfect || a.owner.localeCompare(b.owner))
  }

  function describeLineup(r) {
    const label = {
      perfect: 'Perfect lineup',
      flip: 'Perfect flip',
      avoidable: 'Avoidable loss',
      stolen: 'Stolen win',
    }[r.result]
    const opponent = r.opponent ?? r.opp
    const expected = r.expected == null ? '' : `; average lineup: ${format(r.expected)}`
    return `Week ${r.week} · ${label}${opponent ? ` vs. ${opponent}` : ''} · ${format(r.actual)}–${format(r.oppScore)}${expected}`
  }

  const round = value => Math.round(value * 100) / 100
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
  function moveLabel(move) {
    const incoming = move.incoming.join(', ') || 'No player'
    const outgoing = move.outgoing.join(', ')
    return outgoing ? `${incoming} in; ${outgoing} out` : `${incoming} in`
  }
  function groupMoves(moves) {
    const byKey = new Map()
    for (const row of moves) {
      const key = `${row.kind}\0${row.incoming.join('\0')}\0${row.outgoing.join('\0')}`
      let group = byKey.get(key)
      if (!group) {
        group = {
          kind: row.kind,
          incoming: row.incoming,
          outgoing: row.outgoing,
          net: 0,
          starts: 0,
          starterPoints: 0,
          weeks: [],
        }
        byKey.set(key, group)
      }
      group.net = round(group.net + row.net)
      group.starts += row.starts
      group.starterPoints = round(group.starterPoints + row.starterPoints)
      group.weeks.push(row)
    }
    for (const g of byKey.values()) g.weeks.sort((a, b) => a.week - b.week)
    const all = [...byKey.values()]
    const active = all
      .filter(g => g.net !== 0 || g.starts > 0)
      .sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.weeks[0].week - b.weeks[0].week)
    const zero = all.filter(g => g.net === 0 && g.starts === 0).sort((a, b) => a.weeks[0].week - b.weeks[0].week)
    return { active, zero }
  }
  function renderMoves(moves) {
    const frag = document.createDocumentFragment()
    const { active, zero } = groupMoves(moves)
    for (const g of active) {
      const box = node('details', null, 'move-group')
      const kind = g.kind === 'waiver' ? 'Waiver / free agent' : 'Trade'
      const startsText = g.starts ? `${plural(g.starts, 'start')} for ${format(g.starterPoints)} points` : '0 starts'
      box.append(
        node(
          'summary',
          `${kind} · ${moveLabel(g)} · ${signed(g.net)} estimated points (${plural(g.weeks.length, 'week')}) · ${startsText}`
        )
      )
      const list = node('ul')
      for (const row of g.weeks) {
        const wkStarts = row.starts
          ? `${plural(row.starts, 'start')} for ${format(row.starterPoints)} points`
          : '0 starts'
        list.append(
          node(
            'li',
            `Week ${row.week} · ${signed(row.net)} estimated points (${format(row.withMove)} vs. ${format(row.withoutMove)}) · ${wkStarts}`
          )
        )
      }
      box.append(list)
      frag.append(box)
    }
    if (zero.length) {
      const box = node('details', null, 'move-group')
      box.append(node('summary', `${plural(zero.length, 'zero-impact bench move')} (0 estimated points, 0 starts)`))
      const list = node('ul')
      for (const g of zero) {
        const kind = g.kind === 'waiver' ? 'Waiver / free agent' : 'Trade'
        const wks = g.weeks.map(w => w.week).join(', ')
        list.append(node('li', `${kind} · ${moveLabel(g)} · ${g.weeks.length === 1 ? 'Week' : 'Weeks'} ${wks}`))
      }
      box.append(list)
      frag.append(box)
    }
    return frag
  }

  function draftReceipt(owner) {
    const section = node('div')
    section.append(node('h3', 'Draft regret (not scored)'))
    const alternatives = draft.owners.find(row => row.owner === owner)?.whatIfs ?? []
    // #91's order prioritizes playoff impact. Here “biggest” means the
    // largest regular-season points gain among the published alternatives.
    const best = alternatives.reduce((top, swap) => (swap.regNetPts > (top?.regNetPts ?? 0) ? swap : top), null)
    if (best) {
      const impact = best.playoffImpact
      const wins = impact?.winsAdded
      const notes = [
        `${best.drafted.name} → ${best.passedOn.name} (went ${best.passedOn.picksLater} picks later)`,
        `${signed(best.regNetPts)} estimated regular-season points`,
      ]
      if (Number.isFinite(wins)) notes.push(`${signed(wins)} ${Math.abs(wins) === 1 ? 'win' : 'wins'}`)
      if (impact?.madePlayoffsFlip) {
        notes.push(impact.hypMadePlayoffs ? 'would have made the playoffs' : 'would have missed the playoffs')
      }
      if (impact?.actualSeed != null && impact?.hypSeed != null && impact.actualSeed !== impact.hypSeed) {
        notes.push(`seed #${impact.actualSeed} → #${impact.hypSeed}`)
      }
      section.append(node('p', notes.join(' · ')))
    } else {
      section.append(node('p', 'No published swap added regular-season points.'))
    }
    const link = node('a', 'See the full draft replay')
    link.href = `./draft-what-if.html#owner-${encodeURIComponent(owner.toLowerCase())}`
    section.append(link)
    return section
  }

  function render() {
    const season = Number(select.value)
    const award = awards.seasons?.[season]
    const rows = award?.rows ?? preview(season)
    const sitByOwner = new Map((sit?.perSeason?.[season]?.rows ?? []).map(row => [row.owner, row]))
    const hasDraft = draft?.season === season && Array.isArray(draft.owners)
    const draftOwners = new Set(hasDraft ? draft.owners.map(row => row.owner) : [])
    const winners = award?.winners ?? []
    const byline = !award
      ? season < 2026
        ? 'Historical lineups only. Waiver and trade replays start with 2026.'
        : 'Lineup preview only. Exact perfect flips, roster replays, and championship-bracket wins are not yet published.'
      : award.complete
        ? !award.finished
          ? 'Provisional standings. The award is decided after the championship.'
          : winners.length > 1
            ? `${season} co-winners: ${winners.join(', ')}.`
            : `${season} winner: ${winners[0]}.`
        : `Provisional data. Award scores are withheld: ${
            [
              !award.verified ? 'season ledger coverage is unverified' : '',
              award.missingLineups ? `${award.missingLineups} missing or mismatched lineups` : '',
              award.unresolved ? `${award.unresolved} unresolved ledger entries` : '',
              award.ungraded ? `${award.ungraded} ungraded roster checks` : '',
            ]
              .filter(Boolean)
              .join('; ') || 'no completed matchups'
          }.`
    status.textContent = byline
    const weights = award?.weights
    el('moty-formula').textContent = weights
      ? `Scoring: +${weights.perfect} per perfect lineup, +${weights.flip} per perfect flip, ${weights.avoidable} per avoidable loss, +1 per ${weights.rosterPoints} net roster points, +${weights.berth} for a playoff berth, and +${weights.playoffWin} per playoff win. Everyone is eligible.`
      : defaultFormula
    leaderboard.hidden = rows.length === 0
    receipts.hidden = !rows.some(r => r.lineup?.length || r.moves?.length || draftOwners.has(r.owner))

    const body = el('moty-rows')
    const details = el('moty-details')
    body.replaceChildren()
    details.replaceChildren()
    for (const r of rows) {
      const tr = node('tr')
      const th = node('th')
      th.scope = 'row'
      const link = node('a', r.owner)
      link.href = `./${encodeURIComponent(r.owner.toLowerCase())}.html`
      th.append(link)
      if (winners.includes(r.owner)) th.append(document.createTextNode(' · Winner'))
      tr.append(th)
      const playoffs =
        r.playoffs == null
          ? '—'
          : r.playoffs
            ? r.playoffWins == null
              ? 'Qualified'
              : `Qualified · ${r.playoffWins} W`
            : 'Missed'
      const efficiency = r.efficiency ?? sitByOwner.get(r.owner)?.efficiency ?? null
      for (const value of [
        pct(efficiency),
        format(r.perfect),
        format(r.flips),
        format(r.avoidable),
        signed(r.waiver),
        signed(r.trade),
      ]) {
        tr.append(node('td', value, 'number'))
      }
      tr.append(node('td', playoffs), node('td', format(r.score), 'number'))
      body.append(tr)
      const lines = r.lineup ?? []
      const moves = r.moves ?? []
      if (!lines.length && !moves.length && !draftOwners.has(r.owner)) continue
      const detail = node('details')
      detail.append(node('summary', `${r.owner} · ${r.team || r.owner}`))
      if (lines.length) {
        const list = node('ul')
        for (const row of lines) list.append(node('li', describeLineup(row)))
        detail.append(node('h3', 'Lineup calls'), list)
      }
      if (moves.length) {
        detail.append(node('h3', 'Roster move replays'), renderMoves(moves))
      }
      if (draftOwners.has(r.owner)) detail.append(draftReceipt(r.owner))
      details.append(detail)
    }
  }

  for (const season of seasons) {
    const option = node('option', season)
    option.value = season
    select.append(option)
  }
  select.disabled = false
  select.addEventListener('change', render)
  render()
})()
