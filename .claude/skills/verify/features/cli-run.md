# Run from the terminal

A user runs `shoal doctor` to check the setup without an LLM call, then `shoal` to run the whole pipeline from a terminal. The run prints its progress, a summary, and the report path. It writes findings, triage results, and the report into the working directory, and it then appears in the dashboard's Run History.

## Sub-features

- `doctor-pass` checks Node, `.env`, provider, credentials, spend cap, browser, `BASE_URL`, trackers, and the dashboard build, with no LLM call.
- `doctor-fail` exits 1 and names the fix when something would stop a run, for example a missing `BASE_URL` or credentials.
- `cli-run` runs discovery, roster, browser agents, and triage, then prints `All agents done.` and `[report] <path>`.
- `cli-artifacts` writes `findings/<runId>/`, `logs/report_<runId>.html`, and `logs/<timestamp>_<runId>.json`.
- `cli-in-dashboard` shows the finished terminal run as `Completed` in Run History, with working Triage and Report tabs.

## How to get to it (user POV)

- `shoal doctor` and `shoal`, run from the directory that holds `.env`. In this repo, that is `node bin/shoal.js doctor` and `node bin/shoal.js`.
- `npm start` (`tsx run.ts`) from a clone.
- `--dir <path>` or `--env-file <path>` from another directory. These are not driven here.

## Driving it with Playwright and journey.mjs

Preconditions:

- The instance is healthy (`doctor.sh` exits 0). Commands run with `cwd = $WS`, so the workspace `.env` (scripted LLM, trackers blank) applies.

Steps:

- **Run the journey.** Run `node .claude/skills/verify/scripts/journey.mjs cli-run`.
- **Check the doctor.** Run `(cd "$WS" && node "$REPO/bin/shoal.js" doctor)`. It exits 0, and the output contains `✓ LLM provider        scripted` and `✓ Target app`.
- **Run the pipeline.** Run `(cd "$WS" && node "$REPO/bin/shoal.js")`. It exits 0, and the output contains `All agents done.`, `issues created (local only): 1` or more, and `[report] <path>.html` (the file exists). The run id comes from the `[log] saved: …_run_<digits>.json` line.
- **Check artifacts.** `$WS/findings/<runId>/` holds `triage_result.json` and at least one finding whose body quotes `A tiny store for testing`.
- **Check the dashboard.** Open `$DASHBOARD_URL/runs/<runId>` and choose `Triage`. `Home page first line check` is listed.
- **Record the detail state.** The journey saves `detail-state.json` (the `Cancel run` button, the `LIVE` badge, and the Diary disabled state) and a screenshot of the Log tab.

## Gotchas

- A finished CLI run's detail page shows `LIVE`, an empty streaming log, and a `Cancel run` button, and its Diary tab stays disabled. This is a product bug: `/api/runs/<id>/log` returns 404 for CLI runs. The journey records this state and does not assert it.
- With no `.env` in the cwd, shoal prints `[env] no .env found … (0 variables injected)` and falls back to Anthropic with no key. That is the most common cause of a CLI failure. Check the cwd before anything else.
- `shoal doctor` prints `!` warnings for the spend cap (the scripted model has no price) and for the tracker (none configured). Warnings do not fail it. Only `✗` lines set exit 1.
- Never run `shoal` from the repo root or the user's own config directory. A real `.env` there means real spend and real issues filed.
