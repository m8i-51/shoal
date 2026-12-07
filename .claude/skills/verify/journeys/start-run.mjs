// Start a run from the dashboard, watch it finish, and prove what it produced.
// Feature map: features/start-run.md
import fs from "node:fs";
import path from "node:path";

export default async function ({ page, state, step, shot, api, save, check }) {
  const before = await step("record runs before", async () => (await api("GET", "/api/runs")).body.map((r) => r.runId));

  await step("open dashboard", async () => {
    await page.goto(state.DASHBOARD_URL);
    await page.getByRole("heading", { name: "Run History" }).waitFor();
    await shot("dashboard-before");
  });

  await step("fill the Start Run dialog", async () => {
    await page.getByRole("button", { name: "Start Run" }).click();
    await page.getByRole("heading", { name: "Start Run" }).waitFor();
    await page.getByLabel("App URL").fill(state.TARGET_URL);
    await page.getByLabel("Browser agents").fill("1");
    await page.getByLabel("API agents").fill("0");
    await page.getByLabel("Safety mode").selectOption("safe");
    await shot("start-dialog-filled");
  });

  const runId = await step("press Start; a new run row appears", async () => {
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await page.getByRole("heading", { name: "Start Run" }).waitFor({ state: "detached" });
    let id;
    for (let i = 0; i < 40 && !id; i++) {
      const runs = (await api("GET", "/api/runs")).body;
      id = runs.map((r) => r.runId).find((r) => !before.includes(r));
      if (!id) await page.waitForTimeout(250);
    }
    check(id, "no new run appeared in /api/runs after Start");
    await page.getByRole("button", { name: /Log →|View →/ }).first().waitFor();
    await shot("dashboard-run-row");
    return id;
  });

  await step("open the run and wait for the live log to complete", async () => {
    await page.getByRole("button", { name: /Log →|View →/ }).first().click();
    await page.waitForURL(`**/runs/${runId}`);
    await page.getByText("— Completed —").waitFor({ timeout: 180_000 });
    await shot("run-log-completed");
  });

  await step("Triage tab lists the filed issue", async () => {
    await page.getByRole("button", { name: "Triage", exact: true }).click();
    await page.getByText("Home page first line check").first().waitFor();
    await shot("run-triage");
  });

  await step("Report tab renders the HTML report", async () => {
    await page.getByRole("button", { name: "Report", exact: true }).click();
    const frame = page.frameLocator(`iframe[title="Report for ${runId}"]`);
    await frame.getByText("Home page first line check").first().waitFor();
    await shot("run-report");
  });

  await step("side effects on disk: finding quotes the target, triage + report written", async () => {
    const dir = path.join(state.WS, "findings", runId);
    const files = fs.readdirSync(dir);
    const findings = files
      .filter((f) => f !== "triage_result.json" && f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
    save("findings.json", findings);
    // The scripted LLM quotes page text shoal read from the bench store; this line only exists there.
    // First-run personas see only a screenshot, so require it from at least one (informed) agent.
    const quoting = findings.find((f) => f.body.includes("A tiny store for testing"));
    check(quoting, "no finding quotes the bench store page text");
    const triage = JSON.parse(fs.readFileSync(path.join(dir, "triage_result.json"), "utf8"));
    save("triage_result.json", triage);
    const filed = new Set(triage.issues.flatMap((i) => i.mergedFindingIds));
    check(findings.every((f) => filed.has(f.id)), "triage left a finding unfiled");
    const report = path.join(state.WS, "logs", `report_${runId}.html`);
    check(fs.existsSync(report), `missing ${report}`);
    save(`report_${runId}.html`, fs.readFileSync(report, "utf8"));
  });

  await step("dashboard row shows the completed run with its finding", async () => {
    await page.getByRole("button", { name: "← Back" }).click();
    const run = (await api("GET", "/api/runs")).body.find((r) => r.runId === runId);
    save("run-summary.json", run);
    check(run.status === "completed", `run status is ${run.status}`);
    check(run.findingCount >= 1, "run row shows no findings");
    await page.getByText("Completed").first().waitFor();
    await shot("dashboard-after");
  });

  await step("the LLM calls went to the scripted endpoint, stage by stage", async () => {
    const lines = fs.readFileSync(path.join(state.EVIDENCE, "llm-requests.jsonl"), "utf8").trim().split("\n");
    const stages = new Set(lines.map((l) => JSON.parse(l).stage));
    for (const s of ["product-discovery", "scenario-design", "browser-agent", "triage"]) {
      check(stages.has(s), `no ${s} request reached the scripted LLM`);
    }
    check(!stages.has("unknown"), "a stage the scripted LLM does not know asked for tools (see llm-requests.jsonl)");
    save("llm-stages.json", [...stages]);
  });
}
