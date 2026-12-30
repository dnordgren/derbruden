// This page always has the published sit/start data as a fallback, including
// seasons predating the award. It never estimates a perfect flip from a count.
;(async () => {
  const el = id => document.getElementById(id)
  const select = el('impact-season')
  const status = el('impact-status')
  const leaderboard = el('impact-leaderboard')
  const receipts = el('impact-receipts')
  const defaultFormula = el('impact-formula').textContent.trim()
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
    get('manager-impact').catch(() => ({ seasons: {} })),
    get('sit-start').catch(() => null),
    get('playoff-race').catch(() => null),
    get('draft-what-if').catch(() => null),
  ])
  const seasons = [...new Set([...Object.keys(awards.seasons ?? {}).map(Number), ...(sit?.seasons ?? [])])].sort(
    (a, b) => b - a
  )
  if (!seasons.length) {
    status.textContent = 'Manager impact data is unavailable. Try refreshing the page.'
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
    el('impact-formula').textContent = weights
      ? `Scoring: +${weights.perfect} per perfect lineup, +${weights.flip} per perfect flip, ${weights.avoidable} per avoidable loss, +1 per ${weights.rosterPoints} net roster points, +${weights.berth} for a playoff berth, and +${weights.playoffWin} per playoff win. Everyone is eligible.`
      : defaultFormula
    leaderboard.hidden = rows.length === 0
    receipts.hidden = !rows.some(r => r.lineup?.length || r.moves?.length || draftOwners.has(r.owner))

    const body = el('impact-rows')
    const details = el('impact-details')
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
        const list = node('ul')
        for (const row of moves) {
          const who = `${row.incoming.join(', ') || 'No player'} in; ${row.outgoing.join(', ') || 'no player'} out`
          list.append(
            node(
              'li',
              `Week ${row.week} · ${row.kind === 'waiver' ? 'Waiver / free agent' : 'Trade'} · ${who} · ${signed(row.net)} estimated points (${format(row.withMove)} vs. ${format(row.withoutMove)}); ${row.starts} starts for ${format(row.starterPoints)} points`
            )
          )
        }
        detail.append(node('h3', 'Weekly roster replays'), list)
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
