# Start a run from the dashboard

A user opens the dashboard, chooses Start Run, sets the app URL, the agent counts, and the safety mode, and starts a run. The run appears in Run History. Its detail page streams the live log until the run completes, and then shows what triage filed and the HTML report.

## Sub-features

- `start-dialog` opens the Start Run dialog and accepts the App URL, Browser agents, API agents, Safety mode, and Browser information.
- `start-launch` starts a run. The dialog closes and a new row appears in Run History.
- `run-live-log` streams the log on the run detail page until `— Completed —`.
- `run-triage` shows the filed issues, the findings merged into each, and the "No tracker configured" note.
- `run-report` renders the sandboxed HTML report for the run.
- `run-row-complete` shows the finished row with status `Completed`, the finding count, and agents `n/n`.

## How to get to it (user POV)

- The `Start Run` button at the top right of the dashboard (`/`).
- Advanced → `LLM Base URL`, `Model`, and `API Key` in the same dialog, to start a run against a different OpenAI-compatible endpoint.
- Not driven here: the MCP `start_run` tool (`shoal mcp`) and a scheduled run (the Scheduled Runs panel).

## Driving it with Playwright and journey.mjs

Preconditions:

- The instance is healthy (`doctor.sh` exits 0). No run is in progress, because the server refuses a second run with 409.

Steps:

- **Run the journey.** Run `node .claude/skills/verify/scripts/journey.mjs start-run`. It passes when every step below passes.
- **Open the dialog.** Choose `Start Run`: `getByRole("button", { name: "Start Run" })`. The `Start Run` heading appears.
- **Fill the dialog.** Run `getByLabel("App URL").fill(TARGET_URL)`, `getByLabel("Browser agents").fill("1")`, `getByLabel("API agents").fill("0")`, and `getByLabel("Safety mode").selectOption("safe")`.
- **Start the run.** Choose `Start`: `getByRole("button", { name: "Start", exact: true })`. The dialog detaches, `/api/runs` gains a new `run_<digits>` id, and the row shows a `Log →` or `View →` button.
- **Watch it complete.** Choose that row button. The URL becomes `/runs/<runId>`, and `— Completed —` appears. With the scripted LLM this takes about 15 s.
- **Check triage.** Choose the `Triage` tab. The issue `[ux] Home page first line check` is listed as merged from the run's findings.
- **Check the report.** Choose the `Report` tab. `iframe[title="Report for <runId>"]` contains `Home page first line check`.
- **Check side effects.** These files exist under `$WS`: `findings/<runId>/<findingId>.json` (at least one finding body quotes `A tiny store for testing`), `findings/<runId>/triage_result.json` (every finding id appears in some issue's `mergedFindingIds`), and `logs/report_<runId>.html`.
- **Check the row.** Choose `← Back`. `/api/runs` reports the run with `status: "completed"` and `findingCount >= 1`.
- **Check the stages.** `evidence/llm-requests.jsonl` has the stages `product-discovery`, `scenario-design`, `browser-agent`, and `triage`, and no `unknown` stage.

## Gotchas

- With `Browser agents` set to 1, the boundary pusher `Ren` takes the seat. Active fixed personas raise the browser count: the run log says `bumping caps for fixed members`.
- A finding from a first-run persona says `First line of page text: "Current screen."`, because first-run agents only get a screenshot. Only informed agents quote the page.
- The Report tab is disabled until `HEAD /api/runs/<id>/report` succeeds. Under a dot-directory working path it never succeeds (a product bug, see SKILL.md Gotchas).
- The run row's button reads `Log →` while the run is live and `View →` afterwards. Match both.
- The screenshots directory of a dashboard run does not use the run id. Use `finding.screenshotPath`.
