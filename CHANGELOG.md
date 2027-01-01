# Changelog

All notable changes to shoal are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and shoal aims at
[Semantic Versioning](https://semver.org/spec/v2.0.0.html) — while the version
stays below `1.0.0`, minor-looking releases may still change behaviour.

Releases up to and including `0.1.33` are reconstructed after the fact from
commit messages, pull request numbers, and release dates. This repository's
commit history begins on 2026-08-14 (pull request #22) and does not reach back
to `0.1.20` or earlier, so those releases are not separately documented here.

## [Unreleased]

### Removed

- **Boundary probing is gone.** There is no boundary-pushing browser persona, no roster seat reserved for that person, and no `thresholdCandidates` on a newly discovered product spec. Product Discovery no longer asks for limits to probe, and a run no longer passes area hints from those candidates. A cached spec that still contains `thresholdCandidates` still loads; the field is ignored. First-run information stripping, fixed personas, Product Edge / `edge-risk`, and triage severity are unchanged.

## [0.4.0] — 2026-12-12

### Added

- **The report and run log show each agent's actions used against its budget.** A browser agent that stopped by itself at 6 of 40 actions was logged as `completed` with 6 iterations, and nothing recorded the 40, so an agent that stopped early looked the same as one that came close to its budget. Each agent log now carries `maxIterations`, the report's agent table shows `6 / 40`, and the browser agent's closing log line adds `actions: 6/40`.
- **Browser agents can read longer pages and deeper trees.** `read_page_text` stopped at 2000 characters and `read_accessibility_tree` at depth 6 and 3000 characters. On Redmine the issue list's text is 3.7k characters and an issue edit form's tree 12k characters at depth 12, so agents filed the truncation as a Redmine defect and never saw the Notes box. `SHOAL_READ_PAGE_TEXT_CHARS`, `SHOAL_READ_TREE_DEPTH` and `SHOAL_READ_TREE_CHARS` raise the limits. Unset, they stay as before.
- **`fill` and `select` take an accessibility ref.** Like `click`, they accept a `ref` from `read_accessibility_tree`, and fall back to a field inside a group of the given name. A field named only by its fieldset legend was out of reach: Redmine's issue Notes box is one, and the label lookup found the "Private notes" checkbox instead. First-run personas, which do not get `read_accessibility_tree`, keep the label-only `fill` and `select`.

### Changed

- **A browser agent spends its whole action budget.** `SHOAL_BROWSER_ITERATIONS` was a ceiling that agents rarely reached: on Redmine with a budget of 40, all 6 scenario agents ended their session on the action that called `post_outcome`, after 6–17 of 40 actions, and free-exploration agents stopped after one or two everyday tasks. Now, when an agent's turn ends without a tool call and actions are left, the same session goes on with a short user turn: an agent whose scenario has no outcome yet is asked to record it with `post_outcome` or carry on with it, and any other agent is asked to carry on with its next piece of everyday work. An agent that stops calling tools after such a nudge still ends early, and is logged as `completed` below its budget. A turn the model refused is not nudged. Regression agents and the verifier, once it has recorded its outcome, still end when they stop. The budget still bounds the cost: an agent never spends more than `SHOAL_BROWSER_ITERATIONS` actions, it now spends them rather than leaving them unused.
- **`click` no longer guesses between elements with the same name.** It took the first element whose accessible name contained the text. On Redmine the sidebar comes first in the DOM, so "Sprint 13" hit the sidebar's in-page anchor instead of the version link, and agents reported "clicking does nothing" as a Redmine bug. An exact name match now wins over partial ones, links to the same URL count as one, and a match outside the navigation, sidebar, header and footer landmarks wins over one inside. When two or more candidates are still left, nothing is clicked and the agent gets them with their refs and URLs. The fallback that scores the aria snapshot makes the same choice.

### Fixed

- **Browser agents did not see option groups.** Neither `read_page_text` nor `read_accessibility_tree` showed a select's `<optgroup>` labels. Redmine's User and Assignee selects list an issue's author under "Author / Previous assignee" and again under "Users", so agents saw the same name twice and reported a duplicate account. Page text now writes `[<label>]` before each group's options, and the tree puts them under a `group "<label>"` line.
- **The claude-cli provider dropped every tool.** A tool schema with a nested object became `z.record(z.unknown())`, which makes the CLI's tool list fail, so the model had no tool to open a page with. Schemas are now converted recursively: nested objects, typed array items and string enums.
- **The claude-cli provider loaded the operator's own settings.** The CLI runs with the app under test as its working directory, so it loaded that repository's `CLAUDE.md`, the operator's MCP servers and claude.ai connectors, and with tool search on it deferred shoal's tools out of the first prompt. The session now reads no settings files, connects no other MCP server, and always loads shoal's tools.
- **A claude-cli agent that ran out of turns was logged as an error.** When the model called one tool per turn, the SDK's turn limit ran out before the model stopped, and the run failed with "Claude Code returned an error result". A tool session now ends at its budget and keeps what its tools captured, as the Messages path does. A text-only session still fails, because it can only run out of turns by reaching for tools it was never given.

## [0.3.0] — 2026-12-08

### Added

- **The bench is scored by an LLM judge.** The keyword scorer counted a seeded bug as detected when any one of its keywords appeared anywhere in a finding: "admin" in an unrelated finding matched the missing-auth bug, "this time it was not silently emptied" matched the silent-save bug, and a finding in Japanese matched nothing. `bench/judge.ts` asks a model once per run which seeded bug, if any, each finding actually reports, and counts it only when the finding describes the defect itself. The judge is the provider's default model, not `LLM_MODEL`, so comparing models does not change who grades them (`BENCH_JUDGE_MODEL` overrides it, `BENCH_JUDGE=0` skips it). The keyword score is printed alongside and counts instead when the judge cannot answer. Recorded scores carry a `scorer` field, and the published table has a Scorer column.
- **`BENCH_RUNS=N` runs the bench N times.** One run says little: Haiku runs of the same variant scored anywhere from 1/7 to 4/7. Each run gets a fresh copy of the seeded app, and the bench prints the mean, the range and how many runs found each seeded bug. With `BENCH_RECORD=1` the set becomes one entry with `runs` and `detectionRange`, and the published table shows the range. A one-run record on the same day no longer replaces a multi-run entry. With `BENCH_WORKDIR` the runs share one working directory, so the per-run lines show what carried-over state does.
- **Hand-labeled findings to check the scorers against.** `bench/gold/` holds 136 findings from 19 real bench runs, each labeled by hand with the seeded bugs it reports, and `npm run bench:agreement` grades them with the judge and with keywords. With Claude Haiku 5.5 as the judge, the judge agreed with the hand labels on 98–100% of detection decisions and the keyword scorer on 71–81%; the keyword scorer's detection rate was 19–26 points off on average.
- **Browser agents can test whether the server validates what the browser does.** When a `required` field, `type="email"` or a `pattern` made the browser stop a submit, agents saw the browser's bubble, reported that the form stops an empty submit, and never learned whether the server checks too: in five bench runs, no agent found that the forms app saves a ticket with no email. A click's result now says when the browser stopped the submit and names the rejected fields. The new `submit_without_browser_validation` tool submits the same form with only the browser's own checks off (the submit event still fires, so the app's JavaScript checks still run). It is not offered in `read-only` mode or to first-run personas, and `safe` mode's click guard applies to it.
- **Every page the browser agents reach gets an axe-core audit.** `run_a11y_audit` was there for agents to call, but no agent called it in 14 bench runs, and the seeded missing alt text was never reported. shoal now runs the audit once per page per run (up to 30 pages) and, after the lanes finish, files each critical or serious rule as one `bug` finding that lists the pages and elements it failed on. Moderate and minor rules are left to agents' own audits. No LLM call is involved. `SHOAL_A11Y_AUTO=0` turns it off.

### Changed

- **The published bench numbers are new.** The README's 71% was one run of `claude-sonnet-4`, scored with keywords, which over-count. The baseline is now Claude Haiku 5.5, scored by the judge, five runs per variant in `full` mode, each from a fresh state: store 49% (43–57%), forms 13% (0–33%). The old row stays in the table, marked as keyword-scored. The README's `SHOAL_BENCH_MIN` example moves from 60 to 40 to match.
- **The bench runs in `full` mode.** `npm run bench` now passes `SHOAL_MODE=full` to its run unless `SHOAL_MODE` is set. Its target is the seeded app it starts on localhost, and `safe` mode blocked the row Delete click, so the seeded "delete with no confirmation" bug could not be observed. Recorded scores note the mode in `config`.
- **The persona policy has room to finish.** Its answer (app type, user types, 5–8 recruits with behavioral contracts, instructions) was capped at 1024 tokens and ended on `max_tokens` in every bench run with Claude Haiku 5.5, thinking headroom included. The cap is now 8192.
- **The store's low-contrast label names both buttons.** Buy featured item and Checkout share the seeded `.buy` style, and axe flags both, so the label now says so instead of naming only the Buy button.
- **Each bench run starts from a new working directory.** The bench ran shoal in its own working directory, so a run started from earlier runs' agents and coverage and from the project's `shoal.config.ts` and personas: a store run's personas were reused on the forms app, and the score depended on what had run before. Each run now works in `logs/bench/<variant>_<runId>/`, where its findings, report and screenshots also stay. `BENCH_WORKDIR` reuses one directory, to measure what carried-over state changes.
- **The default model is Claude Haiku 5.5.** Anthropic uses `claude-haiku-5-5`. Bedrock uses `anthropic.claude-haiku-5-5` on Claude in Amazon Bedrock (`AnthropicBedrockMantle`, API version `2026-10-21`). `LLM_MODEL` still overrides either default. Dated InvokeModel ids are a different API and are not what the Bedrock client calls. `@anthropic-ai/bedrock-sdk` 1.1.2 requires `@anthropic-ai/sdk` 1.x, so that dependency moves from 0.128.0 to 1.8.0 and the direct Anthropic client sends `2026-10-21` as well.
- **Models that think by default get room to think.** Claude 5-generation models (Haiku 5.5 included) think unless a request turns it off, and thinking counts toward `max_tokens`. Every Messages call to one of them now gets 4096 more `max_tokens` than the call site asks for, so thinking cannot use up a cap sized for the answer. A turn that still ends on `max_tokens`, or on a `refusal`, is logged as a warning instead of ending silently.

### Fixed

- **A dashboard run with its own LLM endpoint could send the operator's API key to that endpoint.** The start dialog's Advanced section takes an LLM Base URL and API key, and the server removes its own LLM keys from the run's environment so that URL never sees them. But the run (`run.ts`) loaded `.env` again when it started, and `.env` wins over what the run inherits, so the operator's settings came back. When `.env` named an OpenAI-compatible provider (`LLM_PROVIDER=openai`, `openrouter`, `groq`, …) with `LLM_API_KEY`, the run sent the operator's key as a Bearer token to the URL typed into the dialog. With most other `.env` setups (the default Anthropic, Bedrock, or the operator's own `LLM_BASE_URL`), the run ignored the caller's endpoint and used the operator's provider and credentials. The same reload put the `.env` values back over the App URL, safety mode and agent counts chosen for the run, so a run started in `safe` mode ran in `full` mode if `.env` said `full`, and over the `baseUrl` given to the MCP `verify_fix` tool, so it could check the wrong deployment. Runs started by `shoal serve` and `shoal mcp` now set `SHOAL_ENV_PRELOADED=1` and do not read `.env`; they get the values the server loaded when it started. A run with an LLM Base URL now calls that URL through an OpenAI-compatible client (`LLM_PROVIDER=custom`, reported as unpriced) with only the key typed into the dialog. One consequence: an edit to `.env` (by hand, or by `shoal config` or `npm run auth:claude` / `auth:codex`) reaches dashboard and MCP runs only after `shoal serve` or `shoal mcp` restarts.
- **A bench run could explore the real app and file real issues.** `run.ts` loads `.env` with override when it starts, so a `.env` in the directory the bench ran from put back its own `BASE_URL`, `GITHUB_TOKEN` / `GITHUB_REPO` and `MAX_EXPLORERS` over what the bench passed: the run could explore the app in `.env` instead of the seeded one, and file GitHub issues there. The bench now sets `SHOAL_ENV_PRELOADED=1` for its run, so `run.ts` does not read `.env` and uses only what the bench passed.
- **`run_a11y_audit` failed on pages with a strict Content Security Policy.** axe-core was injected with `addScriptTag`, which a CSP that forbids inline scripts blocks (Express's own 404 page sends `default-src 'none'`). It is now evaluated in the page, which a CSP does not block.
- **Claude Haiku 4.5 was priced at Haiku 3.5's rate.** The cost table had $0.80 / $4 per million input / output tokens for `claude-haiku-4-5` and `anthropic.claude-haiku-4-5-20251001-v1:0`. Anthropic's list price is $1 / $5, and so is Bedrock's global-endpoint price, so `SHOAL_MAX_USD` undercounted Haiku 4.5 runs by about 20%. Both are now $1 / $5. Claude Haiku 3.5 stays at $0.80 / $4.
- **The README's Ollama and LM Studio setup sent requests to Anthropic.** Both READMEs told you to set only `LLM_BASE_URL` and `LLM_MODEL`. Without `LLM_PROVIDER`, shoal uses Anthropic and ignores `LLM_BASE_URL`. The run then called Anthropic, with your `ANTHROPIC_API_KEY` if you had one, instead of your local server. The tables now say `LLM_PROVIDER=ollama` or `LLM_PROVIDER=lm-studio`. `LLM_BASE_URL` is needed only when the server is not on its default port. LM Studio has no default model, so it also needs `LLM_MODEL`. `shoal init` and `.env.example` already set `LLM_PROVIDER` and did not change.

- **Path coverage closed off sibling branches.** A screen counted as explored after two turns on it, so a chain 1→2→3→4→5→6 closed off the sibling branch 1→2→3→4→5→7. shoal now keeps a screen-control-destination graph across runs and points free-exploration agents at the nearest unfinished branch.
- **Run reports failed under dot-directory working directories.** Serving a report or the SPA index below a directory like `~/.shoal` or `~/.nvm` returned 500: `res.sendFile` without a root ran the dotfile check on every path segment. The parent directory is now passed as root, so the check only covers the file name.

### Breaking

- **Bedrock no longer reaches Claude models older than 4.7.** The Bedrock client is `AnthropicBedrockMantle` with API version `2026-10-21`, which Bedrock accepts only for Claude 4.7 and later. An `LLM_MODEL` of Claude Haiku 4.5, Sonnet 4.5 / 4.6 or Opus 4.6 on Bedrock, or any dated InvokeModel id (`…-v1:0`), fails. Use `anthropic.claude-haiku-5-5` (the default) or another 4.7-or-later model.
- **The threshold agent lane is gone.** There is no `agentType: "threshold"`, no Swarm `TH` badge, and no `MAX_THRESHOLDS` or `SHOAL_THRESHOLD_ITERATIONS`. The dashboard start API and the MCP `start_run` tool no longer accept `maxThresholds`. A client that still sends `maxThresholds` is ignored — the value is not forwarded. Boundary probing is a browser persona: when an input suggests a limit, they try that limit once, and also empty and one huge number. Product Discovery still records `thresholdCandidates` (a cached spec still loads). Only `area` hints where that person looks first. `signal` and `howToProbe` are not instructions. Findings are that person's `post_feedback`, the same path as other browser personas. Triage severity and Product Edge are unchanged.

## [0.2.3] — 2026-09-07

### Security

- **Playwright errors bypassed the untrusted-content fence.** Every
  page-derived tool result went through `wrapUntrusted` except the catch-all
  in `executeBrowserTool`, and Playwright embeds page-authored text verbatim
  in its errors — a page rendering two identical buttons produces a
  strict-mode dump quoting their contents. Verified against a real browser
  carrying an injected instruction straight into the model's context.
- **Product discovery fenced nothing.** `navigate_and_read` returned raw page
  text and ARIA tree, `fetch_url` returned raw body text, and the discovery
  system prompt had no untrusted-content section — despite producing the
  `ProductSpec` that defines appGoals, features and productEdge for every
  downstream lane, cached and reused across runs.
- **`fetch_url` was an unguarded SSRF.** It fetched any URL the model named,
  with no scheme check and no address filtering, while the model's choice was
  steered by the page content above. Verified reachable: a local service
  returned its contents into the model's context, and 169.254.169.254 was
  reachable the same way. New `framework/safe-fetch.ts` blocks non-http(s)
  schemes, loopback, link-local, private v4, unique-local v6 and the
  unspecified address, resolving hostnames first. It deliberately allows the
  configured `BASE_URL` origin, since the app under test is routinely
  localhost. HTTP redirects are refused (`redirect: "error"`) so a
  same-origin 302 cannot skip the check onto 169.254.169.254 or RFC1918.
  DNS rebinding between check and fetch remains open and is documented
  rather than papered over.
- **The shared artifact was the least protected one.** Trace zips were
  scrubbed of registered secrets; the standalone HTML report — the file meant
  to be attached to a ticket — was not scrubbed at all. Its rendered text now
  goes through the same registry and the same replacement, with base64 image
  URIs lifted out first so a colliding secret cannot corrupt a screenshot.
  Screenshot pixels cannot be scrubbed: a banner in the report and a new
  SECURITY.md section say so plainly rather than implying more protection
  than exists.

### Fixed

- **State files were written non-atomically and read back silently.** Every
  persistent store used a bare `writeFileSync`, and every reader swallowed
  corruption — a truncated `agents.json` made `loadAgents()` return `[]` with
  no warning. Since that file holds the LLM-built persona roster and its
  accumulated memory, a process killed mid-write meant the next run quietly
  rebuilt everything with fresh spend and no error shown. Writes now go
  through `framework/atomic-write.ts` (sibling temp file, then rename), and a
  corrupt file is warned about and quarantined to a `.corrupt` sibling
  instead of being overwritten.
- **A local install of the published package could not start.** `bin/shoal.js`
  looked only for `<packageRoot>/node_modules/.bin/tsx`, which npm hoists to
  the top level on a local install, then fell back to a bare `tsx` that is not
  on PATH — `spawn tsx ENOENT`. Global installs were unaffected. Both `tsx`
  and `vite` are now resolved through Node's own resolution.
- **Four tests could not detect the bug they existed to prevent.** The
  `waitForSessionsToExit` tests only awaited the promise, so they passed
  identically against an implementation that never waited at all — the exact
  failure that leaves an orphaned swarm running after `shoal serve` exits.
  They now assert the promise is still pending before the settling event, and
  cover the multi-session branch that had no coverage.

### Changed

- **The Japanese locale is no longer half-English.** Thirteen `ja` values were
  still the English string, including main dashboard labels and the severity
  badge added in 0.2.2. A new parity test asserts matching key sets and that
  no `ja` value equals its `en` counterpart outside a small explicit
  allowlist — a product name, placeholders, a duration format and a literal
  shell command — which is what stops the next English-only entry going in
  unnoticed.

## [0.2.2] — 2026-09-07

### Added

- **`shoal doctor`.** A preflight check that makes no LLM call and so costs
  nothing: Node version, whether `.env` exists and is readable only by you,
  the provider's credential, whether `SHOAL_MAX_USD` can actually be enforced
  against the configured model, the Playwright browser, `BASE_URL`, any
  enabled tracker (github, jira, notion, backlog, asana — the same variables
  the runtime requires, including a numeric `BACKLOG_PROJECT_ID`), and the
  dashboard build. It exits non-zero only when something would genuinely stop
  a run, so CI can gate on it. Two checks earn it its place: a cap configured
  against an unpriced model can never fire, and `LLM_PROVIDER=claude-cli` with
  `ANTHROPIC_API_KEY` still set bills the metered API rather than the
  subscription the operator chose it for.
- **Severity on filed issues.** `create_issue` now requires one of `critical`,
  `major`, `minor` or `trivial`, judged from observed user impact rather than
  fix difficulty. It is written into the issue body and applied as a
  `severity:<level>` label, and shows as a badge in the dashboard and a
  "critical" card in the report. Common synonyms (`blocker`, `high`, `P2`…)
  are mapped; a level that cannot be placed leaves the issue filed with no
  severity rather than a guessed one.
- **`SHOAL_LANG`.** Sets the language agents write findings and issue text in,
  as a code (`ja`, `pt-BR`, `zh-TW`) or a plain name. Previously the output
  language was an accident of whichever app was under test. Unset behaves
  exactly as before.
- **`SHOAL_LOG_LEVEL`.** `silent | error | warn | info` (default) `| debug`.
  The run summary, dashboard URL, triage results and diff summary are treated
  as program output rather than progress, so `error` gives a quiet run that
  still says what happened; only `silent` suppresses them.
- **Screenshot share of LLM cost.** The run log split a single `inputTokens`
  figure, so a surprising bill gave no hint whether the cause was chatty
  prompts or screenshot volume. Input tokens are now also reported as an
  estimated screenshot/text split, derived from the images actually sent —
  including those nested inside `tool_result` blocks, which is where browser
  screenshots live — and modelling the API's downscale, without which a
  routine 1280x13666 full-page capture would be priced 75x too high. The
  estimate is never used for billing or for the spend cap.

- **Retention for run artifacts.** `logs/screenshots/run_*` and
  `logs/traces/run_*` accumulated one directory per run forever, with nothing
  to clean them up. Every run now prunes directories older than
  `SHOAL_RETENTION_DAYS` (default 30, `0` disables it — a typo or
  out-of-range value warns and falls back to 30) at startup and logs how
  many it removed. Findings JSON, report HTML, and run logs are untouched.

### Changed

- **A provider is now one registry entry.** Facts about an LLM provider were
  spread across five files, and forgetting the one in `cost.ts` meant a local
  provider quietly priced as if it were metered. `framework/providers.ts` holds
  them once, with the free/subscription/local sets derived from flags.
  `LLMClient` is an interface rather than a union that grew an arm per
  provider, and the factory switches on five construction kinds, so adding an
  OpenAI-compatible provider is an entry and no new code. Behaviour is
  unchanged across all twelve resolution paths.
- **Run state has an owner.** `budget.ts`'s spend accounting and
  `trace-scrub.ts`'s secret registry were module-level mutable state, which
  made tests order-dependent — the latter had a `clearKnownSecrets()` escape
  hatch labelled "test-only". Both are now instances with the process-wide one
  kept for the CLI, and `cost.ts`'s OpenRouter cache is one object rather than
  two loose `let`s.
- **The README leads with the problem and the limits.** It opened on an
  architecture diagram; it now states what shoal is for and, before the install
  instructions, what it will not do — the per-run cost, the measured 71%
  detection rate on its own benchmark, non-determinism, false positives, and
  that it never reads your code.
- **Playwright 1.62.1.** The runtime `playwright` dependency moved from
  1.59.1. Existing Chromium installs from an older Playwright may need
  `npx playwright install chromium` once.

### Fixed

- **`@mentions` in LLM-generated persona names.** Persona names are written by
  the model, and reached the issue body's "Reported by:" line, the Screenshots
  list, and the re-report comment signature unescaped, so an injected page
  could make every issue a persona filed ping a real team. Issue titles are
  left as-is: GitHub does not notify on mentions in titles.

- **Triage accepted any `category` string.** The `create_issue` schema listed
  four values, but execute only checked truthiness, so a hallucinated category
  became a GitHub label. Unknown values are now rejected so the model retries.

- **An unenforceable `SHOAL_MAX_USD` warning vanished at `error` log level.**
  The "cap cannot be enforced" line now goes through `log.error`, so a quiet
  CI run still sees that the cap is theatre.

- **Every navigation could hang for 30s on a page holding an open
  SSE/WebSocket connection.** Every `page.goto()` shoal issues — the
  `navigate` browser tool, agent session start, account-manager login/nav,
  product discovery — waited for `networkidle`, which never fires while a
  long-lived connection (an `EventSource`, a live-updating dashboard) keeps at
  least one network exchange open. Switched all of them to `waitUntil: "load"`
  with a 15s timeout (product discovery keeps its existing 10s timeout); the
  settle delays after each navigation (`RUN_TIMINGS.afterNavigateMs`, etc.)
  are unchanged.
- **A fatally failed run exited with code 0.** `main().catch(...)` in `run.ts`
  only set a non-zero exit code for `BudgetExceededError`; any other error
  (a browser-launch failure, a config error — anything that meant the run
  never actually started) was logged and the process still exited 0. That
  made the run indistinguishable from success to anything watching the exit
  code — the weekly workflow and `SHOAL_BENCH_MIN` gate previously could not
  detect a run that never started. `triage-only.ts` had the same gap.
  Both now set `process.exitCode = 1` on any fatal error.
- **`shoal serve` dying left orphaned swarms and "ghost" running runs.** The
  server had no `SIGTERM`/`SIGINT` handler, so killing it (a container
  restart, a deploy) left the spawned `run.ts` child process — and the real
  browser it launched — running with nobody watching it, and its
  `running_<id>.json` behind, which `listRuns()` took at face value and kept
  reporting that run as live forever after. The server now forwards
  `SIGTERM`/`SIGINT` to every unfinished session's child and waits up to 5s
  for those children to exit (SIGKILL after 4s) before `process.exit`, so
  the kill timer is not cancelled out from under the swarm. The child's pid
  is recorded in `running_<id>.json`, and `listRuns()` checks that pid's
  liveness — a dead pid is unlinked and no longer reported as running.
  `running_<id>.json` files from before this fix have no pid and keep the
  previous behaviour.
- **The dashboard failed shoal's own accessibility audit.** Running
  `framework/a11y-audit.ts` against the served dashboard found 11 violation
  types across `/`, `/hall`, and `/runs/:id`: unlabelled schedule hour/minute
  inputs, an empty table header, missing `<main>`/heading structure (no `<h1>`
  on the run detail page, a heading level skipped on the Hall page), and
  widespread text failing WCAG AA contrast (the muted secondary-text colour,
  several category/status badges, and disabled schedule controls that stayed
  focusable and readable at 40% opacity instead of being marked `disabled`).
  Fixed all of them — the same audit now reports zero violations on all three
  pages. Also removed five `outline: none` rules that left keyboard focus
  invisible on form controls with nothing in its place, replaced by one
  `:focus-visible` rule. The standalone HTML report (`framework/report.ts`,
  the artifact actually shared and opened outside the dashboard) had the
  same white-on-badge contrast problem in every one of its badge colours —
  category, finding/agent status, scenario/lens tags, and regression
  outcomes — and is now darkened to match, reusing the dashboard's category
  colours where the category is the same. Its foreground text colours had
  the identical problem — muted gray captions, the amber/green/red status and
  score text, and the violet scenario-ID label all fell below 4.5:1 against
  the backgrounds they actually render on (white cards, the light table
  header, the dark category bar) — and are now darkened the same way,
  checked pair-by-pair against their real background rather than assumed
  against plain white. `header .meta`, already correct as light text on the
  report's dark header bar, is untouched. Text inside a skipped finding card
  stays as-is: `.finding.skipped`'s reduced opacity is a deliberate
  de-emphasis this audit doesn't try to override.
- **Bench scoring matched keywords as bare substrings.** `findingMatchesLabel`
  used `text.includes(keyword)`, so an unrelated finding ("Although the page
  loads quickly... Totally fine otherwise.") was counted as detecting
  `missing-alt-text` (`alt` ⊂ `Although`) and `cart-total-wrong` (`total` ⊂
  `Totally`). Matching now requires word boundaries around each keyword
  (multi-word keywords like "no login" still match as a phrase). That
  boundary requirement in turn broke every keyword in `bench/labels.json`
  and `bench/labels-forms.json` that was a deliberate word *stem* relying on
  substring matching to catch several inflected forms at once —
  `"miscalculat"` (meant to catch "miscalculated"/"miscalculation"),
  `"auth"` ("authentication"), `"sum"` ("sums"), `"confirm"`
  ("confirmation"), `"label"` ("labels"), and `"stack trace"` ("stack
  traces") — so those labels are now spelled out as the actual word forms
  instead. Added `precision` (matched findings / total findings, `null` —
  printed as "n/a", omitted from `bench/scores.json` — for a run with zero
  findings rather than a misleading 0%) alongside the existing
  `unmatchedFindings`, recorded in `bench/scores.json` entries and shown in
  the README's published-scores table; the one existing row predates both the
  boundary fix and these fields, so its new columns read "—" with a footnote.
- **`framework/cost.ts` priced OpenAI models by exact match only.**
  `gpt-4o-mini-2024-07-18` (a dated snapshot) matched nothing and was priced
  as unknown (excluded from `SHOAL_MAX_USD` accounting) instead of falling
  back to `gpt-4o-mini`, the way the Anthropic pricing table already falls
  back for dated Claude model IDs. OpenAI, Anthropic, and Bedrock now share
  one longest-prefix lookup, so the most specific matching entry always wins
  regardless of key order. Bedrock previously used the first table key that
  *either* prefixed or was prefixed by the model id, so a short id like
  `anthropic.claude-opus-4` could steal `anthropic.claude-opus-4-8` pricing.
- **A browser agent's system prompt said "finish after 8-10 actions" no
  matter what `SHOAL_BROWSER_ITERATIONS` / `SHOAL_THRESHOLD_ITERATIONS` were
  actually set to** (default 12). Both prompts now interpolate the real turn
  budget.
- **Starting a second run while one was already in progress** silently
  spawned a second `run.ts` child process competing for the same browser and
  `logs/`/`findings/` files. `POST /api/runs/start` now returns 409, and the
  `start_run` MCP tool now throws, while another run is still active. The
  weekly scheduler had the same gap — it fires unattended, so it is the
  likeliest way to hit this — and now skips the scheduled run with a log
  line when one is already active, recording `pendingDate` for today so a
  later tick the same day retries once the in-flight run finishes, rather
  than missing the week because a swarm outlasts the two-minute fire window.
- **An LLM-written issue body or comment could `@mention` a real GitHub user
  or team.** Every path that hands model-written text to a tracker now wraps
  `@word` in backticks: triage `create_issue` (the body *and* the `edge_risk`
  edge/why fields), returning-user re-report comments, and the regression
  agent's `report_regression` / `mark_verified` (issue body, comment, and
  the original issue title interpolated into the new issue body). A mention
  in a comment on an existing issue notifies every subscriber of that issue,
  not just the mentioned account. Issue titles themselves are left alone —
  GitHub renders them as plain text and does not notify on a mention there.
- `schedule.json` (written by the dashboard scheduler to the working
  directory) is now gitignored.

### Security

- **`safe` mode's destructive-click guard was English-only.** `DESTRUCTIVE_CLICK_PATTERNS`
  only matched English phrasing, so a Japanese UI (`削除`, `購入する`) passed straight
  through the click-level guard in `safe` mode. Added a matching set of Japanese
  patterns (delete, purchase, payment, cancellation, unrecoverable actions, etc.,
  deliberately excluding a bare `送信` so ordinary form submits still work), plus
  `SHOAL_DESTRUCTIVE_PATTERNS` so operators can append their own regexes — invalid
  entries are skipped with a warning rather than crashing the run.
- **A dashboard token holder could exfiltrate the operator's LLM API key.**
  `POST /api/runs/start` accepted a caller-supplied `llmBaseUrl` while the
  spawned run inherited the server's own `LLM_API_KEY`/`OPENAI_API_KEY` from
  its environment, and the OpenAI-compatible client sent that inherited key
  as a Bearer token to whatever URL the caller supplied — pointing
  `llmBaseUrl` at an attacker-controlled server leaked the operator's real
  key. `llmBaseUrl` without `llmApiKey` is now rejected with 400, and
  whenever `llmBaseUrl` is set, the spawned run's environment has the
  server's own `LLM_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
  `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_SESSION_TOKEN`,
  `LLM_BASE_URL`, and `LLM_PROVIDER` stripped before the caller's own
  values are applied, so only the caller's key can ever reach the caller's
  URL. Tracker tokens stay — the child still has to file issues.
- **The run-detail report `<iframe>` had no `sandbox`.** `framework/report.ts`
  generates plain HTML with no `<script>`, so the frame now gets `sandbox=""`
  — no script capability, and critically, never `allow-same-origin`.
- **Playwright traces held typed passwords in plaintext.** `tracing.start({
  snapshots: true })` records every value a `fill()` writes into the page —
  including a password typed during login — inside `trace.trace` /
  `*.network` entries of the saved zip, even though redact.ts already masked
  the same value in console output, run JSON, and the HTML report. Every
  trace zip (each lane's full-session trace and each finding's trace chunk)
  is now scrubbed in place immediately after it is written: known test-account
  passwords and target credentials are registered up front, and any value
  typed into a field detected as a password is added as it happens. A scrub
  failure only logs a warning and never fails the run.
- **"read-only — safe to point at production" undersold what still leaves the
  machine.** `SHOAL_MODE=read-only` only blocks writes to the target app —
  everything agents read (page text, accessibility tree, console/network
  output, screenshots) is still sent to the configured LLM provider. Reworded
  the safety-mode docs (README, README_JA, SECURITY.md, `.env.example`, the
  dashboard's start-dialog hint) to say so, and added a
  [What is sent to the LLM provider](SECURITY.md#what-is-sent-to-the-llm-provider)
  section spelling out exactly what leaves the machine and what controls
  where it goes.

### Changed

- **`@anthropic-ai/claude-agent-sdk` was a hard dependency for everyone, used
  only by `LLM_PROVIDER=claude-cli`.** It is ~200MB of a ~378MB production
  install (measured with `npm pack` + `npm install --omit=dev`) and carries
  Anthropic's own licence, not an OSI-approved one ("SEE LICENSE IN
  README.md"). It is now an optional `peerDependency` (kept in
  `devDependencies` too, so tests and local dev are unaffected) and is
  imported dynamically only when `runClaudeCliSession` actually runs; every
  other provider now installs without it. A measured production install
  dropped from 378MB to 168MB. Using `claude-cli` without the package
  installed now fails with a clear message telling you to
  `npm install @anthropic-ai/claude-agent-sdk`.

## [0.2.1] — 2026-09-03

### Added

- **Triage results reach the dashboard.** Every reader of `findings/` skipped
  `triage_result.json` by name, so the step that decides what the team actually
  receives left no trace in the UI. Triage now records each issue as it files it
  — the findings merged into it, the tracker URL, the edge-risk call and its
  reason, and why a finding was skipped — and a Triage tab on the run detail
  page (`GET /api/runs/:runId/triage`) shows it. A declared product edge and the
  tickets it flagged are finally visible in the same place. Results written
  before this carry ID lists only; they still load, labelled as such.
- **Finding adoption panel.** `coverage/adoption.json` — how many filed issues
  the team fixed versus closed as *not planned* — already steered persona hiring
  and scenario design, but had no API and no UI. `GET /api/adoption` and a
  dashboard panel now show the overall rate, the breakdown by lens and category,
  what is still open, and the most recently resolved issues.
- **Cross-run LLM cost.** Cost was per-run only. The dashboard now shows
  cumulative spend, the per-run average, the last 30 days, total input/output
  tokens, and a per-run trend, derived from `/api/runs` (which now also carries
  token counts). Runs with no estimate are excluded from the total and counted
  separately rather than silently understating it.
- **Product Edge — a declared answer to "fix everything and the product goes
  flat".** A product can now state what it is deliberately sharp about
  (`sharpEdges`) and what it gives up to stay that way (`tradeoffs`). Product
  discovery drafts it from the app; the dashboard's Product Edge panel and
  `PATCH /api/spec/edge` let the team declare their own, and a declared edge is
  kept when discovery runs again instead of being overwritten by a fresh
  inference.
- **`edge-risk` tickets.** With an edge declared, triage still files every
  finding — nothing is dropped or softened — but labels an issue `edge-risk`
  when the obvious fix would blunt a declared edge, and writes the edge at stake
  and what would be lost into the ticket body. Flagged findings are reported in
  `TriageResult.edgeRisks` and `triage_result.json`. Findings categorised as
  `bug` can never be marked this way, and with no edge declared the mechanism
  stays off entirely.

### Security

- **`SHOAL_ALLOWED_HOSTS`, for the recommended reverse-proxy setup.** Putting a
  TLS-terminating proxy in front of a loopback-bound dashboard — exactly what
  SECURITY.md recommends — used to fail outright: a proxy that preserves the
  `Host` header sent one shoal didn't recognise (403 `host not allowed`), and
  one that rewrites `Host` to shoal's own address still forwarded the
  browser's real `Origin` unchanged, which then failed to match (403
  `cross-origin request refused`). Setting `SHOAL_ALLOWED_HOSTS` to the
  proxy's public hostname fixes both checks, and — like a non-loopback
  `SHOAL_HOST` — makes a dashboard token mandatory, since the dashboard is
  reachable from the network either way.
- **`?token=` is no longer a standing credential on `/api` calls.** It was
  documented as a bootstrap-only mechanism (exchanged for an `HttpOnly`
  session cookie on first use) but was still accepted directly on every
  `/api` request afterwards, which put it in server logs and browser history
  as a reusable credential. Only the cookie, or an `Authorization`/
  `X-Shoal-Token` header, authenticates `/api` calls now; the query
  parameter still works exactly once, to establish the cookie.
- **`shoal init` now writes `.env` with `0600` permissions**, not the default
  `0644` — it holds API keys and tracker tokens in plain text, and the old
  permissions left it world-readable on a shared machine. `shoal config`
  re-tightens permissions on an existing `.env` it updates, too.
- Fixed a `fast-uri` transitive dependency vulnerability (via
  `@modelcontextprotocol/sdk` → `ajv`) with a version override; `npm audit`
  is clean again.

### Fixed

- **Amazon Bedrock's default model was retired.**
  `anthropic.claude-3-5-haiku-20241022-v1:0` — used whenever
  `LLM_PROVIDER=bedrock` was set without an explicit `LLM_MODEL` — no longer
  exists. The default is now `anthropic.claude-haiku-4-5-20251001-v1:0`.
  OpenRouter's default moved off a retired Gemini 1.5 generation to
  `google/gemini-2.0-flash-001`. Both defaults now live in one place
  (`framework/llm-client.ts`'s `PROVIDER_DEFAULT_MODELS`), cross-checked by a
  test against `bin/init.js`'s copy of the same table, so the next retirement
  can't silently drift between the two again.
- **`shoal init`'s generated weekly-run workflow had drifted from the shipped
  example.** It still hardcoded Node 20 and `actions/checkout@v4` /
  `actions/setup-node@v4` after both the repo's own CI and
  `shoal-weekly.example.yml` moved to Node 22 and `@v7`. It's now generated
  from that same example file instead of a second hand-written copy, so the
  two can't diverge again.
- **LLM calls only retried on HTTP 429.** A 529 (Anthropic's "overloaded"),
  a 5xx from the provider or an intermediary, or a dropped connection failed
  the whole agent immediately instead of retrying. All of those now retry
  with the same backoff as 429. Also fixed: a `retry-after` header in
  HTTP-date form (RFC 7231's other allowed format, as opposed to a plain
  number of seconds) was parsed with `parseInt`, which returns `NaN` for a
  date string — the run waited `NaN` ms, in practice retrying immediately
  instead of honoring the provider's requested delay.
- **`shoal-bench`'s `BENCH_RECORD=1` always recorded the model as `"unknown"`.**
  It read `ANTHROPIC_MODEL` / `OPENAI_MODEL` / `SHOAL_MODEL`, none of which
  shoal itself ever sets (the real variable is `LLM_MODEL`, selected via
  `LLM_PROVIDER`). It now reads the same `provider`/`defaultModel` shoal's
  own LLM client resolves to.
- **GitHub issue/regression lookups were capped at one page** (20 closed
  issues, 50 open issues) with no way to see more, which silently limited
  regression checking and triage deduplication on any repo whose
  `feedback-agent`-labeled issues outgrew that page. Both now paginate
  through up to 1,000 issues. Also switched to the current `Authorization:
  Bearer` scheme (matching the rest of the GitHub tracker), and a malformed
  JSON response body is now handled instead of throwing.
- **A long-running `shoal serve`'s memory grew without bound.** Every run
  spawned from the dashboard stayed in `activeSessions` — logs, listeners,
  and all — forever, which matters for the weekly-scheduler use case the
  dashboard itself supports. A finished session is now evicted from memory
  30 minutes after it completes; every endpoint that reads a session already
  falls back to its log file when it isn't in memory, so nothing is lost.
- `POST /api/runs/start` now validates `maxBrowsers` / `maxExplorers` /
  `maxThresholds` (integers, 0–8) the same way the MCP `start_run` tool
  already did, rejecting anything else with `400` instead of passing it
  through to the spawned run's environment.

### Changed

- `run.ts` can now be imported without launching a real Playwright browser
  and agent swarm — it had no `NODE_ENV=test` guard around its top-level
  `main()` call (unlike `server/index.ts` and `server/mcp.ts`), which is part
  of why it had no test coverage at all.
- CI now runs `npm run test:coverage` instead of `npm test`, so the coverage
  thresholds already declared in `vitest.config.ts` are actually enforced
  rather than just aspirational.
- `.env.example`'s comments are now in English, matching CONTRIBUTING.md's
  policy for anything a user reads first — it was previously Japanese-heavy
  despite shipping in the npm package as the first file `shoal init` pairs
  with.
- Documented the `codex` provider's Terms note (README/README_JA), matching
  the one `claude-cli` already had: unlike `claude-cli`, it reads and
  refreshes OAuth tokens from `~/.codex/auth.json` directly and calls
  ChatGPT's undocumented backend endpoint itself, an integration pattern
  OpenAI has not published or endorsed.
- Added `CODE_OF_CONDUCT.md` (Contributor Covenant) and `.nvmrc`; CI and the
  publish workflow now read the Node version from `.nvmrc` instead of a
  separate hardcoded value. `package.json` now declares `license`,
  `keywords`, `homepage`, and `bugs` for npm and GitHub's own metadata
  surfaces. The publish workflow now runs lint and the type check before
  publishing, matching CI.

## [0.2.0] — 2026-09-02

### Security

- **The dashboard now binds to `127.0.0.1` by default.** It previously bound
  every interface, leaving `POST /api/runs/start` — which spawns a run against a
  caller-supplied URL and LLM endpoint — open to anyone who could reach the
  machine. Set `SHOAL_HOST` to expose it deliberately.
- **A token is required whenever the dashboard is not on loopback.** Set
  `SHOAL_TOKEN`, or one is generated and printed at startup. The API accepts it
  as `Authorization: Bearer`, `X-Shoal-Token`, or a `?token=` bootstrap URL.
- **Host and Origin checks on every request**, closing DNS rebinding against a
  loopback-bound dashboard and cross-site calls from another open tab.
- **A non-loopback bind is refused unless `SHOAL_ALLOW_INSECURE=1` is set.** The
  listener is plain HTTP, so `SHOAL_HOST=0.0.0.0` in a container spec used to
  serve the token in cleartext with only a log line to say so. Exposure is now
  an explicit decision; shoal still leaves TLS to a reverse proxy.
- **The dashboard token never reaches page JavaScript.** The `?token=…` URL is
  exchanged for an `HttpOnly; SameSite=Strict` session cookie, so an XSS on the
  dashboard origin cannot read the token and reuse it elsewhere, and no
  subsequent request carries it in a URL. shoal warns at startup when an exposed
  listener is plain HTTP.
- **Content from the target app is now fenced before it reaches an agent.** Page
  text, accessibility trees, console output, network errors, DOM diffs, a11y
  audits, swarm signals, and API tool results are wrapped in an untrusted-content
  block, and the agents are told that anything inside it is data, never
  instructions. Attempts to forge the fence are neutralised. See
  [SECURITY.md](SECURITY.md#prompt-injection-from-the-target-app).

### Added

- `SHOAL_MAX_USD` — a hard spend cap. The estimated cost is tracked as responses
  come back; once the cap is reached no further LLM call starts, remaining lanes
  are skipped, and findings already collected are still saved and reported. The
  cap is re-checked before every attempt, so a retry after a long 429 backoff
  cannot slip past it. Pricing that is fetched at runtime (OpenRouter) is loaded
  before the first call; when a model cannot be priced at all, shoal says the cap
  is unenforceable rather than silently counting nothing.
- ESLint (`npm run lint`), wired into CI ahead of the type check.
- `.editorconfig` and a Dependabot config for weekly version updates (security
  updates were already on; version updates were not).
- Env overrides for values that used to be literals in `run.ts`:
  `SHOAL_BROWSER_ITERATIONS`, `SHOAL_THRESHOLD_ITERATIONS`,
  `SHOAL_EXPLORER_CONCURRENCY`, `SHOAL_VIEWPORT`.
- This changelog, and GitHub Releases generated on publish.

### Changed

- `run.ts` split into `framework/browser-tools.ts` (the browser tool layer),
  `framework/agent-tools.ts` (tool schemas), and `framework/run-config.ts`
  (timings and limits). The tool layer takes its collaborators through a context
  object, so it is now unit-tested rather than reachable only through a live run.
- **The minimum supported Node.js version is now 22.** The openai SDK (v7) and
  `concurrently` (v10) both declare `engines: node >= 22`, and the release build
  already ran on 22; CI, the example workflows, and `package.json` now say so
  too. Node 20 is no longer tested.

## [0.1.33] — 2026-08-28

### Fixed

- Session fallback, password redaction, and lane-aware regression checks (#63).
- Persona seed input no longer fires creation on an IME confirmation Enter (#60).

### Added

- Site Map Coverage panel in the dashboard (#61).

## [0.1.32] — 2026-08-28

### Fixed

- Cost calculation for Bedrock Claude 4.x models and inference profiles (#57).
- Backlog regression comments use the issue key form (`XXX-55`) (#58).

### Changed

- Replaced the "grumpy uncle" persona example with a neutral first-time user (#56).

## [0.1.31] — 2026-08-27

### Added

- Threshold agent lane for boundary probing (#50).
- Fixed persona roster, generated from dashboard seeds (#51).
- Site Map Memory for path-level coverage (#52).
- Claude CLI provider, for use with a Claude Code subscription (#54).

## [0.1.30] — 2026-08-27

### Fixed

- `appGoals` are kept as outcomes rather than UI checklists (#48).

## [0.1.29] — 2026-08-27

### Fixed

- Incomplete personas are rejected; empty roles are tolerated (#46).

## [0.1.28] — 2026-08-27

### Fixed

- Multi-actor sessions match roles, and clicks resolve by name or ref (#44).

## [0.1.27] — 2026-08-27

### Fixed

- Account Manager treats an established session as a successful login (#42).

## [0.1.26] — 2026-08-27

### Fixed

- RunLog and memory recording for browser agents (#40).

## [0.1.25] — 2026-08-26

### Fixed

- Login uses the URL found during product discovery, and agents stop guessing
  credentials when session injection fails (#37).
- Diary paths are contained, closing CodeQL path-injection alerts (#38).
- The publish step parses `npm 12 pack --json` (#35).

## [0.1.24] — 2026-08-26

### Fixed

- First-run configuration guidance, and automatic Backlog issue-type selection (#32).
- Account Manager is seeded from `test-accounts/accounts.json` (#33).

## [0.1.23] — 2026-08-26

### Security

- The findings URL proxy allowlists GitHub hosts (SSRF) (#27).

### Changed

- OSS hardening: package contents, quieter example CI, community docs (#31).

## [0.1.22] — 2026-06-25

### Fixed

- Guard against the OpenAI SDK rejecting an empty `apiKey`.

### Added

- Documentation for the dashboard's built-in weekly scheduler.

[Unreleased]: https://github.com/m8i-51/shoal/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/m8i-51/shoal/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/m8i-51/shoal/compare/v0.2.3...v0.3.0
[0.2.3]: https://github.com/m8i-51/shoal/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/m8i-51/shoal/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/m8i-51/shoal/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/m8i-51/shoal/compare/v0.1.33...v0.2.0
[0.1.33]: https://github.com/m8i-51/shoal/compare/v0.1.32...v0.1.33
[0.1.32]: https://github.com/m8i-51/shoal/compare/v0.1.31...v0.1.32
[0.1.31]: https://github.com/m8i-51/shoal/compare/v0.1.30...v0.1.31
[0.1.30]: https://github.com/m8i-51/shoal/compare/v0.1.29...v0.1.30
[0.1.29]: https://github.com/m8i-51/shoal/compare/v0.1.28...v0.1.29
[0.1.28]: https://github.com/m8i-51/shoal/compare/v0.1.27...v0.1.28
[0.1.27]: https://github.com/m8i-51/shoal/compare/v0.1.26...v0.1.27
[0.1.26]: https://github.com/m8i-51/shoal/compare/v0.1.25...v0.1.26
[0.1.25]: https://github.com/m8i-51/shoal/compare/v0.1.24...v0.1.25
[0.1.24]: https://github.com/m8i-51/shoal/compare/v0.1.23...v0.1.24
[0.1.23]: https://github.com/m8i-51/shoal/compare/v0.1.22...v0.1.23
[0.1.22]: https://github.com/m8i-51/shoal/compare/v0.1.21...v0.1.22
