// Fixed Personas panel: seed -> generated persona (one LLM call), retire, restore.
// Feature map: features/personas.md
import fs from "node:fs";
import path from "node:path";
import { ensureRun, panel } from "./lib.mjs";

export default async function (ctx) {
  const { page, state, step, shot, api, save, check } = ctx;
  await step("precondition: a product spec from a finished run", () => ensureRun(ctx));
  const seed = `someone who reads every dialog ${Date.now()}`;
  const personas = panel(page, "Fixed Personas");
  const storePath = path.join(state.WS, "agents.json");
  const stored = () => {
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8"));
    return (Array.isArray(raw) ? raw : raw.agents).find((a) => a.seed === seed);
  };

  await step("create a persona from a seed", async () => {
    await page.goto(state.DASHBOARD_URL);
    await personas.getByPlaceholder(/first-time user who mashes Next/).fill(seed);
    await personas.getByRole("button", { name: "Create" }).click();
    await personas.getByText(`Seed: ${seed}`).waitFor({ timeout: 30_000 });
    await shot("persona-created");
  });

  const id = await step("agents.json holds it as an active fixed persona with a contract", async () => {
    const a = stored();
    check(a, `no agent with this seed in ${storePath}`);
    save("persona.json", a);
    check(a.origin === "fixed" && a.status === "active", `origin=${a.origin} status=${a.status}`);
    check(a.contract?.behavioralRules?.comprehension, "persona has no behavioral contract");
    return a.id;
  });

  await step("Edit the behavioral contract and save", async () => {
    const card = personas.getByRole("listitem").filter({ hasText: `Seed: ${seed}` });
    await card.getByRole("button", { name: "Edit" }).click();
    const traits = personas.getByLabel("Traits", { exact: true });
    await traits.fill("verify: reads the fine print twice");
    await shot("persona-editing");
    await personas.getByRole("button", { name: "Save" }).click();
    await personas.getByText("verify: reads the fine print twice").waitFor();
    check(stored().contract.traits === "verify: reads the fine print twice", "agents.json traits not updated");
  });

  await step("Retire moves it out of the active list", async () => {
    const card = personas.getByRole("listitem").filter({ hasText: `Seed: ${seed}` });
    await card.getByRole("button", { name: "Retire" }).click();
    await personas.getByText(`Seed: ${seed}`).waitFor({ state: "detached" });
    check(stored().status === "archived", `status after retire is ${stored().status}`);
    const listed = (await api("GET", "/api/personas?archived=1")).body.find((p) => p.id === id);
    check(listed?.status === "archived", "archived list does not show it");
  });

  await step("Restore brings it back", async () => {
    await personas.getByRole("button", { name: /Show retired/ }).click();
    await shot("persona-retired-list");
    // Retired rows show only name and role; the scripted LLM names the persona after the seed's last word.
    const row = personas.getByRole("listitem").filter({ hasText: stored().name });
    await row.getByRole("button", { name: "Restore" }).click();
    await personas.getByText(`Seed: ${seed}`).waitFor();
    check(stored().status === "active", `status after restore is ${stored().status}`);
    await shot("persona-restored");
  });

  // Active fixed personas join every later run; leave the roster as this journey found it.
  await step("cleanup: retire the persona again", async () => {
    const card = personas.getByRole("listitem").filter({ hasText: `Seed: ${seed}` });
    await card.getByRole("button", { name: "Retire" }).click();
    await personas.getByText(`Seed: ${seed}`).waitFor({ state: "detached" });
    check(stored().status === "archived", "persona still active after cleanup");
  });
}
