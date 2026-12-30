# Manager of the Year

[Manager of the Year](../src/manager-of-the-year.html) starts with the 2026 season. The season selector also shows older sit/start data, but those seasons are not award seasons. The 2026 page can show published lineup counts and Manager Wins Added receipts before a full replay exists. Those receipts are **not** proof that a stolen win used a perfect lineup.

## Scoring

| Signal                                                        |                                       Award points |
| ------------------------------------------------------------- | -------------------------------------------------: |
| Perfect regular-season lineup (started the best legal lineup) |                                              +0.25 |
| Perfect lineup that turned an expected loss into a win        |                                      +1 additional |
| Avoidable regular-season loss                                 |                                                 −1 |
| Net waiver/free-agent and trade value                         | +1 per 50 fantasy points (negative impact deducts) |
| Championship-bracket berth                                    |                                                 +2 |
| Championship-bracket matchup won                              |                                               +1.5 |

For matchup flips, expected = optimal points × that week's league-wide actual/optimal ratio, as in Manager Wins Added. Compare expected and actual to the opponent's actual. A tie does not flip. The replay cross-checks starter points against official matchup scores and does not compute the league baseline for a partial week.

Everyone is eligible, including non-playoff teams. Consolation wins and byes do not count. Equal displayed award scores share the award. The page names a winner only after ESPN has decided the final championship-bracket matchup and the season's data checks are clear.

## What the replay measures

- Count completed regular-season weeks only, for executed waiver/free-agent adds and accepted player trades. Pre-draft deals and draft-pick value are excluded; a pick in a mixed deal does not cancel the replay of the player legs.
- Measure the difference between the best legal lineups with and without the move, retaining the outgoing players in the no-move case. It is a roster-value estimate, not fantasy points actually scored. The receipts separately show the acquired players' actual starts and starter points.
- A move is first eligible when completed before the first NFL kickoff of a scoring period. It stays eligible while its player legs are unchanged and match the weekly roster. A later move touching any of those players ends that stint. This deliberately skips partial acquisition weeks and does not model alternate future trades or waiver claims.
- Within a team-week, reverse eligible moves newest-first against the same roster. Reversing each move's marginal contribution avoids crediting multiple pickups for the same lineup upgrade. This is an attribution convention; reordering moves can shift credit between them.
- Unmatched legs, absent outgoing-player stats and unverified ledger coverage are not treated as zero-value moves. A dash is unavailable, not zero. A provisional replay can show measured subtotals without an award ranking.

## Draft regret (not scored)

When the published Draft What-If data matches the selected season, Receipts
shows each manager's largest regular-season points gain among their published
non-keeper swaps (within the next six picks for 2026), plus estimated wins and
any changes in playoff qualification or seed. These swaps are evaluated
individually against the rosters managers actually had, not combined into an
optimal redraft. No change to award scoring or eligibility.

## Generate and review

1. Install dependencies with `npm ci`. Use a signed-in session's `ESPN_S2` and `SWID` in git-ignored `scripts/.env`, or set them in the environment. Do not commit cookies.
2. Review the checked-in waiver and trade ledgers for the target season. Refresh waivers with `make waivers` as needed. Compare accepted trades against ESPN and available first-party records (e.g. archived trade messages and weekly roster snapshots); no missing or ambiguous trade terms should be filled in by guessing. ESPN ages transactions out of the response.
3. Run `make manager-of-the-year MOTY_ARGS="2026 --dry-run"` to see coverage counts. Run `make manager-of-the-year MOTY_ARGS=2026` to write a provisional replay. Once ledger completeness is independently verified, add `--verified-ledgers`; missing lineups, unresolved transactions or ungraded roster-weeks still withhold scores.
4. Review the resulting `static/data/manager-of-the-year.json` and run `make build`. The normal site deploy serves that data with revalidation; generating or building the page does not deploy it.

Future seasons can be added to the award archive with the same command while their ledgers are current. The award is not scheduled to publish automatically.
