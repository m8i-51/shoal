// Terminal surface: `shoal doctor`, then `shoal` (a full run), then the run shows up in the dashboard.
// Feature map: features/cli-run.md
import fs from "node:fs";
import path from "node:path";

export default async function ({ page, state, step, shot, api, sh, save, check }) {
  const shoal = `node ${path.join(state.REPO, "bin", "shoal.js")}`;

  await step("shoal doctor reads the workspace .env and passes", async () => {
    const { code, out } = sh(`${shoal} doctor`, { name: "shoal-doctor" });
    check(code === 0, `doctor exited ${code}`);
    check(/✓ LLM provider\s+scripted/.test(out), "doctor did not report the scripted provider");
    check(/✓ Target app/.test(out), "doctor did not accept BASE_URL");
  });

  const runId = await step("shoal runs the whole pipeline from the terminal", async () => {
    const { code, out } = sh(shoal, { name: "shoal-run" });
    check(code === 0, `shoal exited ${code}`);
    check(out.includes("All agents done."), "run did not finish");
    check(/issues created \(local only\): [1-9]/.test(out), "triage filed nothing");
    const report = out.match(/\[report\] (\S+\.html)/)?.[1];
    check(report && fs.existsSync(report), "report path missing or not written");
    const id = out.match(/_(run_\d+)\.json/)?.[1];
    check(id, "no run id in the [log] saved line");
    return id;
  });

  await step("side effects: finding and triage result on disk", async () => {
    const dir = path.join(state.WS, "findings", runId);
    const files = fs.readdirSync(dir);
    check(files.includes("triage_result.json"), `no triage_result.json in ${dir}`);
    const findings = files
      .filter((f) => f !== "triage_result.json")
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
    save("findings.json", findings);
    // First-run personas see only a screenshot; at least one informed agent must have read the page.
    check(findings.some((f) => f.body.includes("A tiny store for testing")), "no finding quotes the bench store page");
  });

  await step("the terminal run is listed and viewable in the dashboard", async () => {
    const run = (await api("GET", "/api/runs")).body.find((r) => r.runId === runId);
    check(run && run.status === "completed", `run ${runId} not listed as completed`);
    await page.goto(`${state.DASHBOARD_URL}/runs/${runId}`);
    await page.getByRole("button", { name: "Triage", exact: true }).click();
    await page.getByText("Home page first line check").first().waitFor();
    await shot("cli-run-triage-in-dashboard");
  });

  // A finished CLI run has no logs/log_<runId>.txt, so /api/runs/<id>/log is 404.
  // The detail page must still read it as finished: no LIVE badge, no Cancel, Diary enabled.
  await step("the finished CLI run does not look live", async () => {
    await page.getByRole("button", { name: "Log", exact: true }).click();
    await page.waitForTimeout(1000);
    const state = {
      cancelRunButtons: await page.getByRole("button", { name: "Cancel run" }).count(),
      liveBadges: await page.getByText("● LIVE", { exact: true }).count(),
      diaryDisabled: await page.getByRole("button", { name: "Diary", exact: true }).isDisabled(),
    };
    save("detail-state.json", state);
    await shot("cli-run-log-tab");
    check(state.cancelRunButtons === 0, `"Cancel run" shown on a finished CLI run: ${JSON.stringify(state)}`);
    check(state.liveBadges === 0, `LIVE badge shown on a finished CLI run: ${JSON.stringify(state)}`);
    check(!state.diaryDisabled, `Diary disabled on a finished CLI run: ${JSON.stringify(state)}`);
  });
}
