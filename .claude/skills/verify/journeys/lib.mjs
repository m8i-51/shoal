// Shared helpers for journeys. Not a journey itself (journey.mjs runs only what you name).
import path from "node:path";

// Dashboard panels have no landmark; each is a div whose header div holds a title span.
export function panel(page, title) {
  return page.locator(`xpath=//div[div/span[starts-with(normalize-space(.), '${title}')]]`);
}

// Precondition for panels that need a product spec and findings: at least one
// finished run in this workspace. Creates it through the real terminal path
// (`shoal` in the workspace, scripted LLM) rather than writing files by hand.
export async function ensureRun(ctx) {
  const runs = (await ctx.api("GET", "/api/runs")).body;
  const findings = (await ctx.api("GET", "/api/findings")).body;
  if (runs.some((r) => r.status === "completed") && findings.length > 0) return;
  const { code, out } = ctx.sh(`node ${path.join(ctx.state.REPO, "bin", "shoal.js")}`, { name: "precondition-cli-run" });
  ctx.check(code === 0 && out.includes("All agents done."), "precondition run failed (see sh-precondition-cli-run.txt)");
}
