// Hall of Issues: every finding across runs, search, category filter, export.
// Feature map: features/hall-of-issues.md
import fs from "node:fs";
import path from "node:path";
import { ensureRun } from "./lib.mjs";

export default async function (ctx) {
  const { page, state, step, shot, api, save, check, outDir } = ctx;
  await step("precondition: a finished run with findings", () => ensureRun(ctx));
  const findings = (await api("GET", "/api/findings")).body;

  await step("Hall nav link opens the Hall with the full count", async () => {
    await page.goto(state.DASHBOARD_URL);
    await page.getByRole("button", { name: "Hall", exact: true }).click();
    await page.waitForURL("**/hall");
    await page.getByRole("heading", { name: "Hall of Issues" }).waitFor();
    await page.getByText(`${findings.length} findings`).waitFor();
    await shot("hall");
  });

  await step("search narrows to findings whose body matches", async () => {
    await page.getByPlaceholder("Search findings…").fill("tiny store");
    const want = findings.filter((f) => `${f.title} ${f.body}`.toLowerCase().includes("tiny store")).length;
    check(want > 0, "no finding mentions the bench page text");
    await page.getByRole("heading", { level: 2 }).first().waitFor();
    const shown = await page.getByRole("heading", { level: 2 }).count();
    check(shown === want, `search shows ${shown} cards, expected ${want}`);
    await shot("hall-search");
  });

  await step("a search with no match says so", async () => {
    await page.getByPlaceholder("Search findings…").fill("zz-no-such-finding");
    await page.getByText("No results matching your search.").waitFor();
    await page.getByPlaceholder("Search findings…").fill("");
  });

  await step("category filter keeps only that category", async () => {
    await page.getByRole("button", { name: "ux", exact: true }).click();
    const want = findings.filter((f) => f.category === "ux").length;
    const shown = await page.getByRole("heading", { level: 2 }).count();
    check(shown === want, `ux filter shows ${shown} cards, expected ${want}`);
    await shot("hall-filter-ux");
    await page.getByRole("button", { name: "All", exact: true }).click();
  });

  await step("Export JSON downloads every finding", async () => {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export JSON" }).click(),
    ]);
    const file = path.join(outDir, "export.json");
    await download.saveAs(file);
    const exported = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(exported) ? exported : exported.findings;
    check(Array.isArray(list), "export is not a findings list");
    const ids = new Set(list.map((f) => f.id));
    check(findings.every((f) => ids.has(f.id)), "export is missing findings the API lists");
    save("export-summary.json", { exported: list.length, api: findings.length });
  });

  await step("a card's run link opens that run", async () => {
    const runId = findings[0].runId;
    await page.getByRole("button", { name: runId }).first().click();
    await page.waitForURL(`**/runs/${runId}`);
    await shot("hall-run-link");
  });
}
