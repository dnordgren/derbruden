# AGENTS.md

Guidance for AI coding agents working in this repo.

## Project

DerBruden.com. Static fantasy football league site for the Der Bruden
ESPN league (id 794521). Plain HTML in `src/`, assets in `static/`.
Deploys to S3 + CloudFront with `make deploy` (profile `static-sites`).
No framework; shared page chunks are inlined at build time by
`scripts/build.mjs` into git-ignored `pub/`.

- Shared design system: `static/css/site.css` holds the palette
  variables, dark mode, type scale, tables, nav, and badge styles.
  Pages link it and keep only page-specific rules inline. Archivo is
  self-hosted in `static/fonts/`. Shared chrome (head links, header,
  nav + sponsor ribbon, footer) lives in `src/partials/` — change it
  there, not per page; the full-page generator template
  (`generate-drafts.js`) emits the same includes and must stay in sync. Bump `site.css?v=N` in
  `partials/head-common.html` whenever site.css changes.

## Commands

- `make build` — inline `<!--#include -->` directives from `src/*.html`
  into git-ignored `pub/`. `deploy-html` runs it automatically; never
  edit `pub/` or deploy `src/` directly.
- `npm ci` — once per checkout/worktree, before running generators or
  tests: the generators depend on `papaparse` (declared in
  `scripts/package.json`, wired up as an npm workspace by the root
  `package.json`) and the test files import the generators, so
  `node --test scripts/*.test.mjs` dies with `ERR_MODULE_NOT_FOUND`
  until this has been run. Deps hoist to the root `node_modules`;
  plain `npm install` at root or in `scripts/` also works. The GitHub
  workflows already do this install; fresh local worktrees are the gap.
- `node scripts/generate-stats.js owners index|all|<owner>` — rebuild
  stats tables into owner pages from `scripts/stats.csv`.
- `make power` — regenerate the Power Rankings table at the top of `src/index.html` from the ESPN API.
- `make drafts` — rebuild `src/drafts.html` and per-owner draft sections
  from the ESPN API.
- `make waivers` — regenerate `static/data/waivers.json` (waiver order +
  season moves) for the waivers section of `src/transactions.html`.
- `make records` — regenerate `src/records.html` (all-time records,
  head-to-head matrix, trophy case, hall of shame) and
  `static/data/alltime-records.json` from the ESPN API. See
  "All-time records" below.
- `node scripts/sync-team-names.js [--dry-run] [season]` — sync ESPN
  team names and owner profile pictures into owner pages and `static/img/`.
- `make playoff` — regenerate `src/playoff-race.html` and
  `static/data/playoff-race.json` (playoff clinch/elimination scenarios)
  from the ESPN API. See "Playoff race" below.
- `AWS_PROFILE=static-sites make deploy` — S3 sync + CloudFront invalidation.
  The apt `aws` binary is broken on the dev machine (old pyOpenSSL clash).
  `~/.zshenv` pins PATH to the working `~/.venvs/awscli` install, so fresh
  shells just work. If a stale session resolves `/usr/bin/aws`, run
  `export PATH="$HOME/.venvs/awscli/bin:$PATH"` first.
- `npx prettier --check <file>` — repo uses the `.prettierrc` config.
  Legacy HTML pages fail prettier; do not reformat them wholesale.
- Static assets deploy with immutable year-long caching. Whenever a file
  under `static/` changes, bump the `?v=N` query in every HTML page (and
  generator template) that references it — e.g. `site.css?v=1` becomes
  `?v=2`. Invalidation clears CloudFront edges but not browser caches,
  so unversioned renames leave returning visitors stale for a year.
  Deploy invalidation intentionally stays a wildcard (`/*`): it costs
  one path regardless of count and avoids missing newly added pages;
  versioned asset names are what actually protect browser caches.
  Images under `static/img/` and `static/ico/` carry `?v=N` like CSS/JS
  (owner logos were resized to 200px in Sep 2026 once versioned).
- CDN notes (verified Sep 2026 with `curl`, no CloudFront read access on
  the deploy user). Compression is on: `d3.v7.min.js` serves gzip
  (280KB to 93KB) and brotli, as does `drafts.html` (239KB to 18KB).
  Query strings are not part of the CloudFront cache key (a never-used
  `?v=` value still returns `Hit from cloudfront`), so `?v=` bumps
  protect browser caches only and the wildcard invalidation must stay.
- Shared page CSS lives in `static/css/site.css`. Pages link it and keep
  only page-specific rules in a small inline `<style>`.
- Shared page chunks (head links, site header, sponsor box, nav, footer)
  live in `src/partials/` and are pulled in with
  `<!--#include file="partials/x.html" key="value" -->`; `{{key}}` in a
  partial is replaced by the attribute value. The directives work in
  source pages AND in generator output: `generate-drafts.js`
  templates emit them, and `build.mjs`
  expands everything before deploy.
- Commit style: `feat:` / `chore:` / `fix:` prefixes, imperative mood,
  Tim Pope guidelines.

## Analytics

- No third-party analytics (no GA4, no Plausible). Tracking is a first-party
  `db_cid` cookie plus CloudFront standard logs v2; see README "Analytics".
- `static/js/analytics.js` is loaded from `partials/head-common.html`, so it
  reaches every page including generator output. Bump `?v=N` there when the
  script changes.
- `scripts/analytics.mjs` is dependency-free (Node stdlib only) and reads
  gzipped v2 NDJSON; v1 TSV field names are tolerated. `make logs` pulls,
  `make analytics` reports. `logs/` is git ignored.
- Bot classification lives in `isBotRequest` in `scripts/analytics.mjs`
  (UA keywords, status >= 400, or a probe path) and is shared by the CLI
  report and `generate-analytics.mjs`. Do not classify on UA alone:
  scanners spoof browser UAs, and a UA-only rule counted a 608-request
  credential scan as human visitors in Nov 2026.
- Enabling CloudFront logging needs admin creds; `static-sites` cannot do
  it (`cloudfront:GetDistribution`, `s3:GetBucketLogging`, and every IAM and
  DynamoDB call return AccessDenied on that user).
- Three settings must all be on or the cookie silently no-ops: output format
  JSON, `cs(Cookie)` in the selected fields, and cookie logging enabled
  (Logs > Manage > Settings, `IncludeCookies`, distribution-wide). With any
  one missing, `cs(Cookie)` is `-`, coverage reads zero, and nothing errors.
  The README lists the full setup and the reporter prints a warning on zero
  coverage.
- Treat the log bucket as pseudonymous PII: private, 90-day lifecycle, never
  joined to identifying data. Do not add a beacon or DynamoDB to this path
  without a question the access log cannot answer.
- Site page: `src/analytics.html` (linked from `src/partials/footer.html`,
  rendered client-side by `static/js/analytics-page.js?v=1` + vendored D3)
  displays aggregate-only metrics from `static/data/analytics.json` (7d/30d/90d
  windows, bot categories/paths, global CloudFront edge POPs via
  `scripts/lib/edge-locations.mjs`, plus compact all-time daily rollups merged
  across runs so trends survive the 90-day S3 log expiration).
- `scripts/generate-analytics.mjs` (`make analytics-data`) builds
  `static/data/analytics.json` with a repeat-write guard (`analyticsDataEqual`).
  Daily GitHub Action `.github/workflows/analytics.yml` (9am ET, two crons for
  DST) syncs `s3://derbruden-logs/` into ephemeral `logs/cloudfront/`,
  regenerates `static/data/analytics.json`, publishes `analytics.html` +
  `analytics.json` with two-path invalidation, and commits when changed.
  `deploy-static` excludes `data/analytics.json` from immutable caching.
- Tests: `node --test scripts/analytics.test.mjs scripts/analytics-cookie.test.mjs scripts/generate-analytics.test.mjs`.

## Power rankings

- Requires `scripts/.env` with `ESPN_S2=<cookie>` (git ignored). `SWID`
  is not required. Cookie expires periodically; re-grab from any signed-in
  browser. See README "Generate power rankings".
- A weekly GitHub Action (`.github/workflows/weekly-publish.yml`)
  runs Tuesday mornings in season: power rankings, then sit-start,
  one deploy, one commit. It needs repo secrets `ESPN_S2`, `SWID`,
  `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
  `DISCORD_WEBHOOK_POWERRANKINGS`. Rotate the ESPN secret when the
  action starts failing with 302s.
- `scripts/post-discord.js` posts top-five rankings to Discord from
  `power-rankings-state.json`. Supports `--dry-run`. It skips posting
  when no regular season games have been played (`week === 0`).
- `TEAM_OWNERS` in `scripts/team-owners.js` maps ESPN team ids to
  owner codes and pages. Both generators import it. Team ids are stable
  franchise slots but verify against the league after each August draft.
- Algorithm: Elo, K=20, margin-of-victory multiplier, seeded from prior
  season win percentage in `stats.csv`. Regular season only
  (`playoffTierType === 'NONE'`).
- Season selection: no argument means August through December maps to
  the current calendar year, January through July to the prior year.
  If that fetch fails, the script falls back one year.
- Regression check: `node scripts/generate-power-rankings.js 2025` must
  rank JO #1 (1564) through DM #10 (1440).

## Trade watcher

- `scripts/watch-trades.mjs` polls league transactions every 10 minutes via
  `.github/workflows/trade-watcher.yml` on `master`. Accepted trades post to
  Discord; proposals land on the web page only (accepted == confirmed, there
  is no third state). Declines/vetoes are page-only when
  `NOTIFY_DECLINED=true`. The watcher commits ledger and dedupe state under
  `static/data/` and publishes `trades.json` to S3 with a single-path
  invalidation.
- Repo secrets: `ESPN_S2`, `SWID`, `DISCORD_WEBHOOK_TRADES`,
  `OPENCODE_GO_API_KEY`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
- Roast agent: right after a trade post, the workflow runs
  `scripts/roast-trade.mjs <posted-trades.json>`. It reads the handoff file
  the watcher wrote to `$RUNNER_TEMP`, pulls rosters, standings, traded-player
  news, and NFL headlines from ESPN, then asks OpenCode Go
  (`muse-spark-1.2-contributor` by default, `ROAST_MODEL` to override) for one
  pithy, evidence-free verdict on
  the losing owner and posts it as a second Discord message. The step is
  `continue-on-error`; LLM failures never block ledger commit or S3 publish.
- Local roast dry run: `LEAGUE_ID=794521 LEAGUE_YEAR=2026 node scripts/
roast-trade.mjs posted-trades.json --dry-run` prints the research packet;
  no API key needed.
- Transaction IDs are UUIDs; dedupe state lives in
  `static/data/trades-state.json`. Empty state seeds silently on first run
  and never back-posts.
- Accepts that arrive with empty `items` (legs still on an unseen proposal)
  are never posted or ledgered blank: they wait in `state.deferred` and
  retry against the proposal cache each poll (`PENDING_RETRY_DAYS=14`,
  `sweepDeferred`, capped at 200). Past the window they ledger as
  `unresolved: true` — the page renders "Trade details pending — see
  ESPN" — and Discord is still never sent an empty trade. `--backfill`
  skips leg-less records the same way.
- Trade terms are persisted machine-readably: each ledger side carries an
  `assets` array (playerId / overallPickNumber) alongside the display
  names, so grading never needs ESPN's aging transaction detail.
- Roster snapshots: `scripts/capture-rosters.mjs` (weekly, piggybacked on
  `weekly-publish.yml`, `make capture-rosters` locally) commits slim
  team→playerId maps per scoring period to
  `static/data/roster-snapshots.json`. Diffing consecutive weeks recovers
  trade terms when ESPN has dropped them: reciprocal hops are confident
  trades, one-way hops need a human check (could be a waiver claim).
  Idempotent merge; `--backfill` fills missing weeks, `--week N` targets
  one, `--dry-run` prints without writing.
- Tests: `node --test scripts/watch-trades.test.mjs scripts/roast-trade.test.mjs scripts/capture-rosters.test.mjs`.
- ESPN auth quirk: transactions need BOTH `ESPN_S2` and `SWID` from one
  login session, served from `lm-api-reads.fantasy.espn.com`. The
  `fantasy.espn.com` host 302s everything now. Player names resolve from
  `sports.core.api.espn.com` without auth.
- Tests: `node --test scripts/watch-trades.test.mjs scripts/roast-trade.test.mjs`.
- GitHub disables schedules after 60 days without commits; re-enable each
  offseason when the notice email arrives.

## Trade grades (branch in progress)

- The optimal-lineup replay engine (grade every post-trade week, rank by
  net points) currently lives on `feat/trade-grades-backfill` — parked,
  not merged. It grades only trades with surviving ESPN terms (2024 on,
  3 of 17), so it ships later alongside a backfill that reconstructs
  history from roster-snapshot diffs, the league Discord, and archived
  trade emails. First-party `assets` + weekly roster snapshots mean new
  trades never need the backfill path.

## Draft history

- `scripts/generate-drafts.js` fetches `view=mDraftDetail` per season
  (ESPN keeps drafts back to 2018) and writes `src/drafts.html` plus a
  "Draft Picks" section into every owner page between
  `<!-- DRAFT_HISTORY_START -->` / `<!-- DRAFT_HISTORY_END -->` markers
  (first run inserts them before `</main>`).
- Requires the same `scripts/.env` `ESPN_S2` as power rankings.
- Player info resolves from `sports.core.api.espn.com`, season-scoped:
  `/seasons/<year>/athletes/<id>` gives draft-day team; some records are
  thin and fall back to `/athletes/<id>`. Free agents show no position.
- `scripts/draft-players.json` caches player lookups keyed
  `<season>:<playerId>`. Commit it; reruns only fetch new picks.
- ESPN quirks: pre-draft slots carry `playerId: -1` (filter or phantom
  picks appear); D/ST ids are `-(16000 + NFL team core id)`; negative
  ids other than `-1` resolve via `/seasons/<year>/teams/<n>`.
- Tests: `node --test scripts/generate-drafts.test.mjs`.
- Rerun each year after the live draft finishes.
- Draft What-Ifs (`make whatif`, `scripts/generate-draft-what-if.mjs`):
  replays each owner's non-keeper picks against every non-keeper player
  taken by another team within the next 6 overall picks (sliding window)
  using weekly optimal-lineup deltas against actual rosters, then
  simulates regular-season standings and the 6-team playoff bracket
  match-by-match. Keeps up to 2 independent swaps per owner (distinct
  drafted picks and candidates), writes `static/data/draft-what-if.json`
  (excluded from immutable caching in `deploy-static`) and
  `src/draft-what-if.html` (linked from the 2026 draft section of
  `src/drafts.html`). Supports `--offline` with git-ignored
  `scripts/.whatif-cache/`. Tests: `node --test scripts/generate-draft-what-if.test.mjs`.

## Transactions

- `scripts/generate-waivers.mjs` fetches `view=mTeam` (teams carry
  `waiverRank`, lower is better priority, and the response carries the
  current `scoringPeriodId`) and waiver transactions
  (`view=mTransactions2&scoringPeriodId=1..N`, filter types `FREEAGENT` +
  `WAIVER`) and merges them into a full-season ledger in
  `static/data/waivers.json`, keyed by transaction id (fresh records win,
  so a PROPOSED claim that later executes updates in place). Fetching
  every scoring period keeps the ledger self-healing if a daily run is
  missed, and keeping the ledger uncapped (newest first) preserves full
  season history and accurate move totals. A run whose fetch comes back
  empty keeps the existing ledger and only logs a warning.
- Needs BOTH `ESPN_S2` and `SWID` (same auth quirk as trades). Player names
  resolve from `sports.core.api.espn.com`; cache lives in
  `scripts/waiver-players.json` keyed `<season>:<playerId>`, pruned to the
  current season each run. Commit it.
- A daily GitHub Action (`.github/workflows/waivers.yml`, two cron windows
  for DST) publishes `transactions.html` + `waivers.json` with a two-path
  invalidation, then commits when files changed. Idle runs change nothing.
- Moves keep statuses EXECUTED and PROPOSED only; declined/failed claims are
  dropped. The full season is retained with no move cap.
- `deploy-static` excludes `data/waivers.json` from the recursive rm/sync
  (like `trades.json`) so full deploys never delete it or give it immutable
  caching.
- Tests: `node --test scripts/generate-waivers.test.mjs`.

## All-time records

- `scripts/generate-records.js` fetches every season from 2018 (ESPN
  keeps nothing earlier; 2014–2017 live only in stats.csv) and writes
  `static/data/alltime-records.json` plus the body of
  `src/records.html` between `<!-- RECORDS_START -->` /
  `<!-- RECORDS_END -->` markers (first run creates the page; its
  template emits partial includes like the other generators).
- Requires the same `scripts/.env` `ESPN_S2` as power rankings.
- Sections: records, head-to-head matrix, trophy case, hall of shame.
  Weekly marks and h2h include playoffs; droughts and champions merge
  stats.csv back to 2014.
- Luck lives on the same page: `make luck` (`scripts/generate-luck.mjs`)
  upserts All-Play standings + Luck Index between `<!-- LUCK_START -->` /
  `<!-- LUCK_END -->` markers in `src/records.html` (same file, distinct
  markers, so `make records` and `make luck` never clobber each other).
- Playoff berth = played a `WINNERS_BRACKET` game. Consolation ladder
  and losers bracket are consolation rounds. Champion = winner of the
  latest-week winners-bracket game; its existence also marks the season
  complete for drought purposes.
- Win streaks span seasons, count playoff wins, reset on ties.
- Regression check: `node scripts/generate-records.js --check` must
  pass. It compares per-owner regular-season W-L, playoff flags, and
  champions against stats.csv since 2018. Two known csv errors are
  whitelisted: JO and DN marked as 2018 playoff teams, but that
  bracket had four teams (`playoffTeamCount=4`; both lack `PORnk`).
  Derek chose to leave the csv untouched.
- Tests: `node --test scripts/generate-records.test.mjs`.
- Rerun after each week or whenever records change; no scheduled
  action exists.

## Owner viz charts

- `make viz` (`scripts/generate-owner-viz.mjs`) injects an
  `<!-- OWNER_VIZ_START/END -->` section into every owner page: PF/PA
  dumbbell, Elo trajectory, head-to-head grid. Same `scripts/.env`
  `ESPN_S2` as power rankings; `--offline` rebuilds from cache only.
- Data embeds per page as `<script type="application/json"
id="owner-viz-data">`; `static/js/owner-charts.js` renders client-side
  on vendored d3. Bump its `?v=` in `renderSection` when it changes.
- ESPN schedules survive back to 2018 (like drafts); 2014-2017 404.
  Elo replays the power-rankings algorithm over regular season games,
  reseeded each season from prior stats.csv win pct. Regression anchors:
  final 2025 ratings JO 1564 and DM 1440 must hold.
- H2H counts all decided games including playoffs to match the matrix on
  records.html; games vs former franchises (not in TEAM_OWNERS) are
  skipped. Raw league JSON caches under git-ignored
  `scripts/.viz-cache/`.
- A 2018 schedule entry can lack `home`/`away`; extractGames guards it.
- Tests: `node --test scripts/generate-owner-viz.test.mjs`.

## Sit/start efficiency

- `make sitstart` (`scripts/generate-sit-start.mjs`) compares actual
  starter points (ESPN `lineupSlotId` at fetch time) against the optimal
  legal lineup from the same weekly roster (backtracking over eligible
  slots, same approach as the trade-grades `optimalLineup`).
- Regular-season decided weeks only, 2018 on (same convention as luck).
  Efficiency = actual / optimal; a perfect week is actual == optimal
  within 0.005. Actual keeps negative starter scores (e.g. D/ST) so
  season actuals match official PF exactly; optimal benches negatives
  for 0. Career efficiency weights by point totals, not by averaging
  per-season efficiencies.
- Writes `static/data/sit-start.json`, renders `src/sit-start.html`
  (`<!-- SITSTART_START/END -->` markers, season selector plus a d3
  season-over-season trend chart via `static/js/sit-start.js`), injects
  a season-by-season section into each owner page ahead of the
  draft-history block, and adds the nav link in
  `src/partials/nav.html`. Same `scripts/.env` `ESPN_S2` as luck;
  `--offline` rebuilds from git-ignored `scripts/.sitstart-cache/`.
- Win% (regular-season W-L from `stats.csv`, two-digit seasons mapped
  to full years) joins every table and overlays as a dashed line on a
  second axis when exactly one owner is isolated on the chart. Seasons
  with no csv row yet (in-progress) show a dash. Excluded former
  owners live in `EXCLUDED_OWNERS` (SHEN, kicked out).
- A weekly GitHub Action (`.github/workflows/weekly-publish.yml`, same
  Tuesday run as power rankings: generate, deploy, commit) keeps the
  page, data, and owner sections fresh in season.
- Real slot counts come from `mSettings` `lineupSlotCounts`; fallback
  is QB1/RB2/WR2/TE1/FLEX1/DST1/K1. Bye/injured players have no actual
  split and score 0 on both sides.
- Tests: `node --test scripts/generate-sit-start.test.mjs scripts/generate-mwa.test.mjs`.
- Manager Wins Added rides the same pass too: each decided week gets a league-average efficiency (total actual over total optimal across included owners, same per-team numbers as sit-start so bye/injured zeros match); expected = optimal x average. A win is stolen when expected trails the opponent's actual, a loss is avoidable when expected beats it (strict inequalities; ties neutral). MWA = stolen − avoidable, ranked descending. Results extend `sit-start.json` (`managerWinsAdded` key plus `stolen`/`avoidable`/`mwa` on season and career rows), render as a Manager Wins Added career table plus season selector on `src/sit-start.html`, and add Stolen/Avoidable/MWA columns to each owner-page sit/start section.

## Manager of the Year

- `make manager-of-the-year MOTY_ARGS="2026 --verified-ledgers"`
  (`scripts/generate-manager-of-the-year.mjs`) scores each season starting
  in 2026 and writes `static/data/manager-of-the-year.json` (excluded from
  immutable caching in `deploy-static`). Page lives at
  `src/manager-of-the-year.html` (linked from `src/owners.html`,
  `src/records.html`, and `src/sit-start.html`; no top-nav tab),
  rendered client-side by `static/js/manager-of-the-year.js` (bump `?v=N`
  when it changes). Methodology and review steps live in
  `docs/manager-of-the-year.md`.
- Auth: loads `scripts/.env` then repo-root `.env` fallback; needs BOTH
  `ESPN_S2` and `SWID` because it queries `mTransactions2` for executed
  `ROSTER` drop-only moves (which end acquisition stints without appearing
  in `waivers.json`).
- Scoring (`WEIGHTS`): `+0.25` per perfect regular-season lineup, `+1`
  additional per perfect flip (perfect lineup that turned an expected loss
  into a win), `-1` per avoidable loss, `+1` per `50` net roster points
  from executed waivers and post-draft player trades (replayed newest-first
  via optimal-lineup diff), `+2` for a championship-bracket berth, and
  `+1.5` per `WINNERS_BRACKET` win. Everyone is eligible; consolation,
  placement (3rd/5th), and bye weeks do not count. `Eff%` (`actual /
  optimal`) is shown in the table alongside the scored signals; Draft
  What-If "Draft regret" appears in Receipts when available and is not
  scored.
- ESPN quirks: `kona_player_info` omits `limit` (ESPN rejects `limit`
  without a `sort`); outgoing pool players without an actual weekly split
  score `0` (bye/DNP) only once the pool confirms actuals were returned
  for that week. Withholds scores whenever ledgers are unverified or any
  lineup/move/roster-week is missing or ungraded.
- Tests: `node --test scripts/generate-manager-of-the-year.test.mjs`.

## Playoff race

- `scripts/generate-playoff-race.mjs` fetches `view=mSettings` (for
  `playoffTeamCount` and `matchupPeriodCount`) + `view=mTeam` /
  `view=mMatchupScore` and writes `static/data/playoff-race.json` plus the
  body of `src/playoff-race.html` between `<!-- PLAYOFF_RACE_START -->` /
  `<!-- PLAYOFF_RACE_END -->` markers (template emits partial includes).
- Requires `ESPN_S2`; `SWID` optional like power rankings. Same season
  selection (Aug-Dec → current year, Jan-Jul → prior) with one-year
  fallback.
- Algorithm: regular season only (`playoffTierType === 'NONE'`). Standings
  sort by wins + 0.5×ties, then PF (the league's
  `playoffSeedingRule: TOTAL_POINTS_SCORED`). Clinch/elimination enumerate
  all 2^n remaining-game outcomes (head-to-head respected, capped at
  n=20); clinched = worst rank ≤6 even losing tiebreaks, eliminated =
  best rank >6 even winning tiebreaks. When n=0, final PF order decides.
  Future points are ignored for tiebreak — conservative wins-only groups.
- Late-season gate: `DEFAULT_START_WEEK = 11` for a 13-week season (first
  2025 clinch was week 10, first elimination week 12). The generator still
  writes the page pre-gate but `isLateSeason` is false and Discord posting
  skips. Override with `--start-week=N` or `PLAYOFF_START_WEEK`.
- Repeat-post guard: when the race is unchanged since the last run
  (everything but the `generated` date identical, and the page re-rendered
  with the old date matches), the generator leaves both files untouched
  (`raceDataEqual`). The workflow publishes/posts only when files change,
  so no-op Mondays stay silent — the final standings post once, not every
  Monday after the regular season ends.
- Monday hypotheticals: while the current week's games are live,
  `currentLeaderForGame` (live score leader) builds "hold" (leaders hold)
  vs "flip" (underdogs rally) for that week, then re-enumerates the rest
  of the season for each. Rendered side-by-side and in the Discord embed.
- Weekly GitHub Action (`.github/workflows/races.yml`) runs Mondays
  9pm ET (01:00 UTC Tue in EDT, 02:00 UTC Tue in EST; two crons cover DST)
  in season. Publishes `playoff-race.html` + both race JSONs with a
  three-path invalidation and commits when changed. Discord posting is
  gated on the `RACE_DISCORD_ENABLED` repo variable and off by default.
  Secrets: `ESPN_S2`, `SWID`, `DISCORD_WEBHOOK_PLAYOFFRACE`,
  `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
  `scripts/post-playoff-discord.mjs` posts the
  embed (`--dry-run` previews, `--force` ignores the gate). Renamed from
  the old split `playoff-race` / `diaper-race` workflows when the two pages
  merged into one (PR #59) so a single run generates, publishes, and
  commits both races with no push races.
- `deploy-static` excludes `data/playoff-race.json` like the other JSON
  feeds so full deploys never delete it or give it immutable caching.
- Tests: `node --test scripts/playoff-race.test.mjs`.
- Likelihoods (`computeOdds`): each remaining game is weighted by
  PF-implied strength — weekly scoring means with league-blended
  variance (`computeScoreStats`, `gameWinProb`; preseason falls back to
  coin flips). Teams tied on wins at a cutoff split the contested spots
  evenly; with no games left, ties resolve by actual PF. PO% = share of
  outcomes finishing top 6, D% = share finishing last. Exact enumeration
  up to 20 remaining games, seeded 20,000-sample Monte Carlo past that
  (deterministic per league state, so the no-repost guard holds).
  Rendered as `PO%`/`D%` columns and appended to both Discord embeds.
- Pivotal games (`computePivotalGames`): each remaining game is fixed
  each way, odds recomputed over the rest (seeded MC, deterministic),
  ordered by week with the biggest share-swing first within each week. Rendered with winner → effect
  lines plus the favorite's win probability; shifts under 8 points fold
  into an 'everything else' line. Page-only — Discord stays compact.

## Diaper race

- `scripts/generate-diaper-race.mjs` tracks the last-place "diaper" (worst
  record, lower PF breaks the tie — loser wears one for the league pic).
  Fate math lives in the playoff module (`computeDiaperFate`: cutoff N-1
  makes `computeClinchEliminated`'s clinched -> safe and eliminated ->
  doomed). The diaper script writes `static/data/diaper-race.json` only
  (same `--dry-run` / `--start-week` / season args, same late-season gate
  and repeat-post guard); the single races page renders diaper `d`/`s`
  badges in its one combined table from the playoff generator.
- `make diaper` regenerates the diaper section + JSON from the ESPN API
  (same `scripts/.env` `ESPN_S2` as the playoff race); `make races` runs
  both generators. `scripts/post-diaper-discord.mjs` posts
  the worst-first embed (`--dry-run` previews, `--force` ignores the gate)
  through the shared `DISCORD_WEBHOOK_PLAYOFFRACE` secret, linking
  `playoff-race.html#diaper`.
- The unified weekly GitHub Action (`.github/workflows/races.yml`)
  runs both generators Monday 9pm ET, publishes the combined page +
  both JSONs, and commits when changed. The 0-2 Discord embeds are
  parked behind the `RACE_DISCORD_ENABLED` repo variable (both steps
  skipped while it is unset; `gh variable set RACE_DISCORD_ENABLED
  --body true` turns them back on).
- `deploy-static` excludes `data/diaper-race.json` like the other JSON feeds.
- Tests: `node --test scripts/diaper-race.test.mjs`.

## Relegation backtest

- `scripts/generate-relegation.mjs` (`make relegation`) models the
  divisional relegation vote proposal: divisions rebased yearly from
  prior-year results (A = top 5, B = bottom 5; intra-division pairs
  meet twice, cross pairs once over 13 weeks; template in
  `TEMPLATE_13`, verified by tests).
- Method: weekly scores are opponent-independent in fantasy, so each
  season's actual weekly scores are held fixed and only pairings
  change. Backtest window is target seasons 2019–2025 seeded from
  2018–2024 (ESPN weekly data starts 2018; stats.csv aggregates cannot
  be re-scheduled). Seeding is prior-year All-Play % (primary,
  schedule-independent) with a prior-year W-L sensitivity pass.
- 2021–2022 were 14-week regular seasons; week 14 is one extra
  cross-division round (`WEEK_14`) and those seasons are flagged.
- A franchise with no prior season is seeded last (2019: team 12
  replaced departed team 6 / SHEN).
- A second variant (`proposal` key in the JSON) models the refined
  proposal alongside the full rebase: divisions move 2-up / 2-down
  recursively from the simulated prior season (`nextDivisions`), and
  playoff spots split 4 (Division A) / 2 (Division B) by W-L
  (`fourTwoField`). The vote page carries a section for it.
- League JSON caches under git-ignored `scripts/.relegation-cache/`;
  `--offline` rebuilds from cache only. Same `scripts/.env` `ESPN_S2`
  as power rankings. Writes `static/data/relegation.json`,
  `docs/relegation-backtest.md`, and the vote page
  `src/votes/relegation.html` (built to `pub/votes/relegation.html`;
  `build.mjs` recurses into `src/` subdirectories except `partials`).
  The page is deliberately NOT linked from the nav or any other page —
  it is shared by direct URL for the league vote. It uses root-relative
  asset paths and no nav partial, because the shared partials assume a
  top-level page. `deploy-static` excludes `data/relegation.json` and
  copies it separately like the other data feeds. No workflow and no
  Discord post: a one-off vote analysis, not a recurring page.
- Tests: `node --test scripts/generate-relegation.test.mjs scripts/build.test.mjs`.

## Team name & logo sync

- A weekly GitHub Action (`.github/workflows/team-names.yml`) runs
  Tuesdays at 8am ET year round (two cron windows cover DST). Same repo
  secrets as power rankings minus the Discord webhook.
- `scripts/sync-team-names.js` rewrites each `<h1>` inside
  `.owner-logo-header` as `OWNER - <ESPN team name>` and syncs each
  team's ESPN `team.logo` into `static/img/owner-<code>-logo.webp`.
- Logos send ESPN auth cookies only to HTTPS `*.fantasy.espn.com` hosts
  (needed for ESPN-hosted uploads on `mystique-api.fantasy.espn.com`),
  follow redirects manually to strip cookies off-host, convert/resize to
  200px WebP (q=80, 2x retina for the 100px circular avatar, handling
  both ESPN SVG vector packs and custom raster uploads) via `sharp`, and
  write atomically. Whenever an owner's `.webp` changes, the script
  bumps `?v=N` on that owner's page so browser caches pick up the new
  image after `make deploy` uploads to S3 and invalidates CloudFront.
- `scripts/owner-logos-state.json` tracks `{ url, sha256 }` of each
  owner's last-synced source image so unchanged weeks skip re-encoding,
  S3, CloudFront, and commits. Fetch/decode errors on an individual
  owner's logo warn and leave the existing image intact without failing
  the run.
- Tests: `node --test scripts/sync-team-names.test.mjs`.

## Wacky stat (detector + poster)

- Generator: `scripts/generate-wacky-stat.mjs` — deterministic
  detectors (blowout, Monday flip, h2h streak, milestones, player
  records, …) over cached ESPN pulls in git-ignored
  `scripts/.wacky-cache/`; prints ranked candidates, posts nothing.
- Rarity floor: league-history detectors must rank ≤30th all-time
  (tunable `--max-rank=N`); post nothing rather than noise.
- The cache has no expiry: scheduled runs pass `--fresh` (drops only
  the target season + week cache files for a live re-pull; history
  stays cached). `--snapshot` saves the in-progress week's live games
  0, and there is NO fallback to `playerPoolEntry.appliedStatTotal` —
  that field is stale for not-yet-played players and fabricated live
  candidates (issue #71). Live mode fires only decidable claims:
  bench-flip pairs and perfect weeks involving players with no actual
  line yet are suppressed, and the gap is accepted — there is no
  completed-week rerun, so a flip that only becomes real after the
  Sunday evening run never surfaces (issue #71 decision). Two Muse
  crons (not GHA) drive it:
  Sun ~15:30 CT snapshot, Sun ~18:45 CT `--live` analysis delivering
  provisional candidates for editorial approval.
- Poster: `scripts/post-wacky-discord.mjs` — posts ONE hand-approved
  text via the `DISCORD_WEBHOOK_WACKYSTAT` webhook. Dry-run by
  default; only an explicit `--send` posts. Never wire it to a
  workflow or schedule: the editorial approval is the gate.
- Tests: `node --test scripts/generate-wacky-stat.test.mjs scripts/post-wacky-discord.test.mjs`.

## ESPN fantasy API gotchas

- Base URL is `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/...
seasons/<year>/segments/0/leagues/794521`. The older
  `fantasy.espn.com/apis/v3` domain 302s for every request now.
- The league is private. Anonymous calls return 302. Send the espn_s2
  cookie. Never commit cookies or AWS keys.
- `schedule[].winner` values are uppercase: `HOME`, `AWAY`,
  `UNDECIDED`, or lowercase `tie`.
- Future matchups carry numeric `totalPoints: 0` and `winner:
UNDECIDED`. Filter on decided winners only or phantom ties appear.
- Team abbreviations change year to year; team `id`s do not.

## Shared script helpers

- `scripts/lib/espn.mjs` owns env-file parsing (`loadEnvFile` /
  `applyEnvFile` / `resolveConfig`), cookie auth, league URLs, `fetchJson`
  with ESPN-flavored errors, and `defaultSeason`. `lib/html.mjs` owns
  `escapeHtml`, `ownerLink`, `upsertSection` (marker splice + full-page
  create), and `writeJsonAtomic`. `lib/discord.mjs` owns
  `postDiscordMessage` (with 429 retry) and the cache-busting page URL.
  New generators must import from `lib/` instead of copying these.
- Tests import the helpers from `lib/` directly (e.g. `defaultSeason`,
  `escapeHtml`); `generate-sit-start.test.mjs` also covers MWA (the old
  `generate-mwa.test.mjs` was merged into it).

## Working agreements

Derek's standing rules for any agent working in this repo. These outrank
convenience; when in doubt, stop and ask.

- Always work in a git worktree, never in the main checkout.
  `git worktree add ~/workspace/repos/derbruden-<task> -b fix/<task>`
  The main checkout at `~/workspace/repos/derbruden` stays on `master`.
- When the task is complete: commit on the branch, push it, and open a PR.
  `gh` is already authenticated as dnordgren. Then stop and wait.
- Never merge a PR without Derek's explicit instruction. He reviews every PR.
- Never run `make deploy` without explicit instruction. Merging does not
  deploy; site deploys are manual (`AWS_PROFILE=static-sites make deploy`).
- No git identity is configured on the dev machine. Before committing, set it
  in the worktree:
  `git config user.name "Derek Nordgren"`
  `git config user.email "dnordgren@users.noreply.github.com"`
- Remove a worktree after its PR merges (`git worktree remove <path>`) so
  stale checkouts don't pile up.
