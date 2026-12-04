# shoal verification map

This directory is the maintained source for verifying shoal's user-facing behavior. Read this index before you drive the app, then use the matching feature file as the recipe. Each feature has a runnable journey in `../journeys/` with the same name.

## Baseline preconditions

- Start an instance with `.claude/skills/verify/scripts/up.sh [instance]`. It gives a fresh, empty workspace, the bench store as the target, the scripted LLM, and `shoal serve` on free ports.
- `.claude/skills/verify/scripts/doctor.sh [instance]` exits 0.
- Drive only the instance you started. Its URLs and paths are in `verify-runs/<instance>/state.env`.
- Run CLI commands from the instance workspace (`$WS`), never from the repo root.

## Driving conventions

- Run journeys with `node .claude/skills/verify/scripts/journey.mjs <feature> [--inst <instance>]`.
- Use roles and accessible names taken from `web/src/i18n/en.json`. The runner pins the dashboard to English.
- Scope `Edit`, `Save`, `Cancel`, and `+ Add` to a panel with `panel(page, "<Panel title>")` from `journeys/lib.mjs`. Several panels share these names.
- A feature that needs a product spec or findings calls `ensureRun(ctx)`. It makes a real terminal run when the workspace has none.
- A journey that changes shared state, such as an active fixed persona, restores it before it ends.

## Proof and skip reporting

- UI proof is a screenshot of the action and one of the resulting state, plus a second view of the stored value: the file under `$WS` or the API.
- CLI proof is the command, its cwd, its exit code, and its output (`sh-*.txt`).
- A run's proof includes `llm-requests.jsonl`. It shows which pipeline stages ran.
- Report an entry point that you did not drive as not verified. Do not count it as verified through another path.
- A journey that cannot reach its precondition fails with the reason. Never loosen its assertions.

## Feature entry contract

Each feature file starts with an H1 title and a paragraph that describes the user-visible behavior. Four H2 sections follow, in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with Playwright and journey.mjs`, and `Gotchas`.

## Features

- [Start a run from the dashboard](./start-run.md): the Start Run dialog, the live log, the run row, and the Triage and Report tabs of a run.
- [Run from the terminal](./cli-run.md): `shoal doctor`, `shoal`, and the terminal run as it appears in the dashboard.
- [Hall of Issues](./hall-of-issues.md): findings across runs, search, category filter, export, and the link to a run.
- [App Goals and Product Edge](./goals-and-edge.md): edits saved into the product spec.
- [Fixed Personas](./personas.md): a persona from a seed, contract edit, retire, and restore.

## Not yet mapped

These surfaces exist but have no feature file or journey yet. Verifying one means writing its file first.

- Scheduled Runs panel (`schedule.json`, `PATCH /api/schedule`).
- Diary tab (`POST /api/runs/:id/diary`). It works against the scripted LLM.
- Cancel a running run (the `Cancel run` button and `POST /api/runs/:id/cancel`).
- Swarm tab, and the Experience, Cost, Adoption, and Site Map panels.
- Hall import from a GitHub raw or gist URL. It fetches the internet.
- `shoal mcp`, the stdio MCP server: `start_run`, `get_run_status`, `list_findings`, `verify_fix`, `get_experience_score`.
- `shoal init` and `shoal config`, the interactive `.env` wizards. Driving them needs a PTY.
- `shoal diff`, `shoal triage`, and `npm run bench`.
- Issue tracker filing (GitHub, Jira, Notion, Backlog, Asana). It needs a disposable tracker and the user's approval.
