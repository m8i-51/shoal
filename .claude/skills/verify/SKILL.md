---
name: verify
description: Launch and drive shoal (this repo's multi-agent web exploration tool) the way a user does, and capture evidence. Covers the `shoal serve` web dashboard (driven with Playwright) and the `shoal` / `shoal doctor` CLI, run against the bundled bench store with a scripted offline LLM endpoint, so there is no API key and no spend. Use it to prove that a change to the dashboard, the run pipeline, triage, reports, personas, or goals and edge works in the running app, not only in unit tests.
---

# Verify shoal

shoal has three user surfaces:

- The web dashboard (`shoal serve`). This is the primary surface: start runs, watch them, read triage and reports, and edit goals, edge, personas, and schedule.
- The CLI (`shoal`, `shoal doctor`, `shoal init`). It runs the same pipeline from a terminal.
- The MCP server (`shoal mcp`, stdio) for coding agents.

This skill drives the first two. Everything runs from the repo root. The helpers are in `.claude/skills/verify/scripts/`, the journeys are in `.claude/skills/verify/journeys/`, and the feature map is in [`features/README.md`](features/README.md). Read the map's file for a feature before you verify it.

## What makes this safe to run

`up.sh` starts three processes, each in its own process group with its own free port:

1. **Target app**: the bench store (`bench/app.ts`), a small Express shop with deliberate bugs.
2. **LLM**: `scripts/scripted-llm.mjs`, an OpenAI-compatible endpoint that answers each pipeline stage with a fixed script. shoal reaches every provider through `LLM_BASE_URL` (`framework/llm-client.ts`), so a full run executes shoal's real code (discovery, roster, browser agent in real Chromium, triage, HTML report) with no key and no cost.
3. **Dashboard**: `shoal serve`, with its working directory set to a fresh, empty workspace. The workspace holds `logs/`, `findings/`, `product-specs/`, `agents.json`, `schedule.json`, and `cache/`, and has its own `.env`. shoal loads that `.env` with override, so it wins over the inherited environment. It sets the scripted LLM, `BASE_URL` set to the bench store, `MAX_BROWSERS=1`, `MAX_EXPLORERS=0`, `SHOAL_TRACE=0`, and blank `ISSUE_TRACKERS` / `GITHUB_TOKEN` / `GITHUB_REPO`. A verification run therefore never files a real issue.

Instances are isolated: `up.sh a` and `up.sh b` can run side by side. Never drive a shoal you did not start with `up.sh`. A user's own `shoal serve` (usually `:4000`) has their real `.env`, keys, and trackers. Never run `shoal` in the repo root or any directory other than an instance workspace, for the same reason.

The scripted LLM proves the plumbing, not the judgment. Its finding is canned. The one exception is that the browser agent's finding quotes the first sentence of page text shoal actually read from the bench store (`A tiny store for testing. Browse items, manage your cart.`), and journeys assert that quote. A change to prompts or to agent reasoning quality needs a real model. See [Real-model runs](#real-model-runs).

## Launch

```bash
npm ci                                    # once per checkout, if node_modules is missing
.claude/skills/verify/scripts/up.sh       # instance "default"; pass a name for another
```

`up.sh` rebuilds `web/dist` on every launch, writes the workspace `.env`, starts the three processes, and waits until each one is usable: the bench store serves `/`, the scripted LLM answers `/health`, and the dashboard returns a JSON array from `/api/runs` and serves the built bundle. It then prints the URLs and `verify-runs/<instance>/state.env`. Source that file to get `DASHBOARD_URL`, `TARGET_URL`, `LLM_URL`, `WS` (workspace), `EVIDENCE`, ports, and process group ids. It refuses to start an instance that is already running.

The workspace starts empty: no runs, no product spec, no personas. Journeys that need data create it through a real run (see `journeys/lib.mjs` `ensureRun`).

Code changes: `shoal serve` does not watch files. After you change `server/`, `framework/`, `run.ts`, or `web/src/`, run `down.sh` and then `up.sh`. A run spawned by the dashboard loads `run.ts` fresh, but the server process does not reload.

## Doctor

```bash
.claude/skills/verify/scripts/doctor.sh   # read-only; exit 0 = worth driving
```

Run it first, and again whenever anything looks off. It checks that:

- each process group is alive
- each port is held by our own process group, not someone else's server
- the bench store, the scripted LLM, and `/api/runs` answer
- the dashboard serves the `web/dist` bundle from this checkout
- the workspace `.env` still points at the scripted LLM with trackers blank

It also reports runs in progress. If anything fails, run `down.sh` and then `up.sh`. Do not patch a live instance.

## Drive

Dashboard journeys use Playwright through the runner:

```bash
node .claude/skills/verify/scripts/journey.mjs start-run            # or: cli-run, hall-of-issues, goals-and-edge, personas
node .claude/skills/verify/scripts/journey.mjs personas --inst b    # another instance
node .claude/skills/verify/scripts/journey.mjs /path/to/new.mjs     # an ad-hoc journey file
```

A journey is a module that exports `default async function (ctx)`. The runner gives it these fields:

| Field | Use |
| --- | --- |
| `ctx.page` | A Playwright page, 1280x900, dashboard language pinned to English through `localStorage["shoal-lang"]` |
| `ctx.step(label, fn)` | One transcript line per step. A throw fails the journey. |
| `ctx.shot(name)` | A numbered full-page screenshot |
| `ctx.api(method, path, body)` | A JSON call to the dashboard API |
| `ctx.sh(cmd, {cwd, name})` | A shell command. The default cwd is the workspace. The output is saved as evidence. |
| `ctx.save(name, data)` | Writes an evidence file |
| `ctx.check(cond, msg)` | Throws unless `cond` is true |
| `ctx.state` | The state file as an object |

Selectors come from the English strings in `web/src/i18n/en.json`. The UI has almost no test ids, so use roles and accessible names:

- `getByRole("button", { name: "Start Run" })` and `getByLabel("App URL")` (start dialog labels wrap their inputs)
- `getByPlaceholder("Search findings…")`
- Panels have no landmark. Use `panel(page, "App Goals")` from `journeys/lib.mjs`, which matches the div whose header span starts with the title, then scope `Edit` / `Save` / `Cancel` inside it, because every panel has buttons with those names.
- Persona cards are `listitem`s inside the `Fixed Personas` panel.
- The report is an `iframe[title="Report for <runId>"]` (sandboxed).

CLI surface: run the CLI from the workspace, never from the repo root:

```bash
source verify-runs/default/state.env
(cd "$WS" && node "$REPO/bin/shoal.js" doctor)
(cd "$WS" && node "$REPO/bin/shoal.js")          # a full run, about 15 s
```

From a journey, call `ctx.sh(...)` (see `journeys/cli-run.mjs`).

API: every dashboard action goes through `/api/*` (`server/index.ts`). Prove behavior through the UI first. Use the API as the second, read-only view of the stored result, not as a substitute for the user path.

## Evidence

Each journey writes to `verify-runs/<instance>/evidence/<journey>-<timestamp>/`:

- `transcript.jsonl`: one line per step, API call, shell command, and screenshot
- `NN-<name>.png`: screenshots of the action and the resulting state
- `console.jsonl`: browser console errors and warnings, page errors, failed requests, and every 4xx/5xx with its URL
- `sh-*.txt`: each shell command with its cwd, exit code, and output
- side-effect copies that the journey saves: finding JSON, `triage_result.json`, the report HTML, the product spec, the persona, the exported findings
- `result.json`: `{ ok, error }`. A failure also writes `FAILED.png`.

`verify-runs/<instance>/evidence/llm-requests.jsonl` logs every LLM request the instance received: the stage, the turn, the tools offered, and the scripted reply. It shows which pipeline stages actually ran.

Proof standards:

- Drive the real user path: the dashboard button or the CLI command. Do not write files into the workspace or call internal functions to fake a state.
- Capture the action and the resulting state, not only the last screen.
- Check the side effect on disk next to what the UI shows: `findings/<runId>/*.json`, `triage_result.json`, `logs/report_<runId>.html`, `product-specs/<host>.json`, `agents.json`. A toast or a re-rendered list is not proof of persistence. Reload, or read the file.
- The only mock is the LLM. It sits at a production boundary that shoal already isolates (`LLM_BASE_URL`). The target app, the browser, the dashboard, and the filesystem are real. Trackers are off, not mocked. Proving that issues are filed in GitHub, Jira, or another tracker needs a disposable tracker project and the user's approval.
- A journey that cannot reach its precondition fails and says why. Never loosen an assertion to make it pass.

## Cleanup

```bash
.claude/skills/verify/scripts/down.sh     # or: down.sh <instance>
```

`down.sh` sends SIGTERM to the three process groups it recorded. `shoal serve` forwards the signal to an in-flight run and SIGKILLs it after 4 s. After a grace period, `down.sh` SIGKILLs whatever is left in those groups. It never kills by process name. It copies the process logs into `evidence/proc-logs/`, deletes the workspace and the state file, and prints the evidence path. Evidence survives. Delete `verify-runs/` yourself when you no longer need it (it is gitignored). Run `down.sh` after every failed attempt too, so broken runs do not leave processes or ports behind.

## Helpers

| Script | Invocation | Does |
| --- | --- | --- |
| `scripts/up.sh` | `up.sh [instance]` | Builds the dashboard and launches target, scripted LLM, and dashboard in an empty workspace. Waits until usable. |
| `scripts/doctor.sh` | `doctor.sh [instance]` | Read-only health check. Exit 1 if not worth driving. |
| `scripts/journey.mjs` | `node journey.mjs <journey> [--inst name] [--headed]` | Runs a journey with evidence capture. Exit 0 = every step passed. |
| `scripts/down.sh` | `down.sh [instance]` | Kills what `up.sh` started, deletes the workspace, keeps the evidence. |
| `scripts/scripted-llm.mjs` | `node scripted-llm.mjs --port <n> --log <file>` | The offline LLM. `up.sh` starts it. Run it by hand only to debug a stage. |

`SHOAL_VERIFY_ROOT` moves `verify-runs/`. It must not pass through a dot-directory (see Gotchas).

## Real-model runs

The scripted LLM recognizes a stage by the tool names it is offered: `output_spec` means discovery, `add_agent` means persona designer, `create_issue` means triage, and so on. When shoal adds a stage or renames a tool, `llm-requests.jsonl` logs `"stage":"unknown"` and the `start-run` journey fails on that check. Teach `script()` in `scripted-llm.mjs` the new stage. Do not drop the check.

To judge prompts or agent behavior, put a real provider in the workspace `.env` (for example `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=…`, `SHOAL_MAX_USD=1`) and restart with `down.sh` and `up.sh`. This costs real money, and a real model reads the bench store and sends it to the provider. Ask the user before you do it. The journeys assert the scripted finding text, so with a real model, check the run's own findings instead.

## Gotchas

- **The dashboard rate limit is 120 API requests per minute per client.** It covers every `/api/*` call: page loads, 5 s polling, and `ctx.api`. Back-to-back journeys used to hit 429 halfway, which showed in the UI as `Could not save persona` and similar errors. `journey.mjs` now waits for the window to reset when fewer than 70 requests remain, and it prints a `note` line and counts `rateLimited` in `result.json` whenever a 429 occurs. Treat a failure that comes with 429s as a pacing problem before you call it an app bug.
- **Dot-directory paths break the Report tab.** When `shoal serve`'s working directory path contains a dot-directory (for example `.verify/`), `GET /api/runs/<id>/report` returns 500. Express `sendFile` dotfile guard. The Report tab then never enables. This is a product bug, and `up.sh` refuses such roots. The SPA fallback uses the same call.
- **The boundary pusher holds the only browser seat.** With `MAX_BROWSERS=1`, the browser agent is always `Ren` (`agent_boundary_pusher`), not one of the personas the persona designer hires. Raise the count in the Start dialog to see hired personas run.
- **Screenshot directory names do not match the run id.** A run started from the dashboard writes screenshots under `logs/screenshots/run_<other timestamp>/`, because `run.ts` names that directory with its own `Date.now()`. Follow `finding.screenshotPath`. Do not build the path from the run id.
- **Expected 404s on an empty workspace.** `/api/spec`, `/api/experience`, `/api/adoption`, and `/api/site-map` return 404 until a run creates the data. `console.jsonl` shows them with their URLs. They are not regressions.
- **Sticky header in full-page shots.** After a scroll, a full-page screenshot shows the sticky header partway down the image. The capture causes this. It is not a layout bug.
- **Hall import fetches the internet.** "Load" accepts only `raw.githubusercontent.com` and `gist.githubusercontent.com` URLs and fetches them through the server. No journey drives it, because it depends on outside content.
- **Diary and persona creation are LLM calls.** They work offline against the scripted LLM, which returns canned text. With a real model, each costs money.
- **A finished CLI run looks live in its detail page.** This is a product bug. Only a run started from the dashboard writes `logs/log_<runId>.txt`. For a CLI run, `/api/runs/<id>/log` returns 404, so the detail page shows `LIVE`, an empty streaming log, and a `Cancel run` button, and the Diary tab stays disabled, even though the run list says `Completed`. The `cli-run` journey records this state in `detail-state.json` and does not fail on it. Prove a CLI run with its terminal output (`sh-*.txt`) and its Triage and Report tabs. Once the bug is fixed, turn that record into an assertion.
