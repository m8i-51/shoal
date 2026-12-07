// App Goals and Product Edge panels: edits persist into the product spec on disk.
// Feature map: features/goals-and-edge.md
import fs from "node:fs";
import path from "node:path";
import { ensureRun, panel } from "./lib.mjs";

export default async function (ctx) {
  const { page, state, step, shot, save, check } = ctx;
  await step("precondition: a product spec from a finished run", () => ensureRun(ctx));
  const host = new URL(state.TARGET_URL).host.replace(/[^a-zA-Z0-9]/g, "-");
  const specPath = path.join(state.WS, "product-specs", `${host}.json`);
  const readSpec = () => JSON.parse(fs.readFileSync(specPath, "utf8"));
  const stamp = Date.now();
  const goal = `Verify goal ${stamp}: a shopper can check out without help`;
  const edge = `Verify edge ${stamp}: every page is plain HTML on purpose`;

  const goals = panel(page, "App Goals");
  const edgePanel = panel(page, "Product Edge");

  await step("App Goals shows the discovered goals", async () => {
    await page.goto(state.DASHBOARD_URL);
    for (const g of readSpec().appGoals) await goals.getByText(g).waitFor();
    await goals.screenshot({ path: path.join(ctx.outDir, "goals-before.png") });
  });

  await step("add a goal and save", async () => {
    await goals.getByRole("button", { name: "Edit" }).click();
    await goals.getByRole("button", { name: "+ Add goal" }).click();
    await goals.getByRole("textbox").last().fill(goal);
    await shot("goals-editing");
    await goals.getByRole("button", { name: "Save" }).click();
    await goals.getByText(goal).waitFor();
  });

  await step("the goal is in the spec file and survives a reload", async () => {
    check(readSpec().appGoals.includes(goal), "appGoals in the spec file lacks the new goal");
    await page.reload();
    await goals.getByText(goal).waitFor();
  });

  await step("declare a sharp edge and save", async () => {
    await edgePanel.getByRole("button", { name: "Edit" }).click();
    await edgePanel.getByRole("button", { name: "+ Add" }).first().click();
    await edgePanel.getByPlaceholder(/keyboard-first/).last().fill(edge);
    await shot("edge-editing");
    await edgePanel.getByRole("button", { name: "Save" }).click();
    await edgePanel.getByText(edge).waitFor();
  });

  await step("the edge is in the spec file, stamped human, after a reload", async () => {
    const spec = readSpec();
    save("product-spec.json", spec);
    check(spec.productEdge?.source === "human", `productEdge.source is ${spec.productEdge?.source}`);
    check(spec.productEdge.sharpEdges.includes(edge), "sharpEdges lacks the new edge");
    await page.reload();
    await edgePanel.getByText(edge).waitFor();
    await shot("goals-and-edge-after");
  });
}
