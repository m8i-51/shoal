# Fixed Personas

A user types a short seed, such as "someone who reads every dialog", and shoal expands it into a fixed persona with one LLM call. The persona has a name, a role, a backstory, lenses, and a behavioral contract. Active fixed personas join every run. A user can edit the contract, retire a persona, and restore it.

## Sub-features

- `persona-create` sends a seed with Create. A card with `Seed: <seed>` appears, and `agents.json` holds the persona with `origin: "fixed"` and `status: "active"`.
- `persona-edit` uses Edit, a changed contract field such as `Traits`, and Save to persist into `agents.json`.
- `persona-retire` uses Retire. The card leaves the active list, and the status becomes `archived`.
- `persona-restore` uses `Show retired (n)` and then Restore. The card returns, and the status is `active`.
- `persona-joins-run` puts an active fixed persona in the next run. The run log shows `bumping caps for fixed members`. It is not asserted by this journey (see `cli-run`).

## How to get to it (user POV)

- The `Fixed Personas` panel on the dashboard (`/`). Creating a persona needs a product spec. Without one, the server answers 400 `product spec required…`.
- Related but different: `personas.yaml` (or `.yml` / `.json`, or `SHOAL_PERSONAS`) in the working directory holds templates that the persona designer draws from when it hires auto agents. These are not fixed personas, and they are not driven here.

## Driving it with Playwright and journey.mjs

Preconditions:

- A product spec exists. The journey calls `ensureRun`.

Steps:

- **Run the journey.** Run `node .claude/skills/verify/scripts/journey.mjs personas`.
- **Create.** Fill the panel's input whose placeholder matches `/first-time user who mashes Next/` with a unique seed, then choose `Create`. Within 30 s, `Seed: <seed>` appears. The scripted LLM names the persona `Seeded <last word of seed>`.
- **Check the store.** `$WS/agents.json` has an agent with this `seed`, `origin: "fixed"`, `status: "active"`, and `contract.behavioralRules.comprehension`.
- **Edit the contract.** In the card (`getByRole("listitem").filter({ hasText: "Seed: <seed>" })`), choose `Edit`, fill `getByLabel("Traits", { exact: true })`, and choose `Save`. The card shows the new traits, and so does `agents.json` `contract.traits`.
- **Retire.** Choose the card's `Retire`. The card detaches, `agents.json` status is `archived`, and `/api/personas?archived=1` lists it as archived.
- **Restore.** Choose `Show retired (n)`, then `Restore` in the `listitem` that has the persona's name. The `Seed:` card returns, and the status is `active`.
- **Clean up.** Choose `Retire` again so that later runs in this workspace do not include the persona.

## Gotchas

- Active fixed personas join every later run and raise the browser count. A persona left active changes what later run journeys see. That is why the journey retires its persona at the end.
- The scripted persona has a `first-run` contract, so in a run it gets only `view_screen` and cannot quote page text.
- Retired rows show only the name and role. Use the scripted name (`Seeded <last word of seed>`) to find yours among earlier ones.
- Creation is rate-limited to 10 per minute per server (`personaCreateLimiter`).
