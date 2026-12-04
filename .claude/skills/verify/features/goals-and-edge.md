# App Goals and Product Edge

Product discovery drafts the app's goals and its product edge. On the dashboard, a user corrects both. Goals guide the goal-gap detector. A declared edge makes triage label tickets whose obvious fix would blunt the edge. Saved edits go into the product spec file and survive a reload and re-discovery.

## Sub-features

- `goals-view` lists the discovered `appGoals` in the App Goals panel.
- `goals-edit` uses Edit, `+ Add goal`, a typed goal, and Save to persist into the spec's `appGoals`.
- `goals-remove` drops a goal with `×` and Save. It is not asserted yet.
- `edge-view` shows `No edge declared…` or the declared sharp edges and trade-offs.
- `edge-edit` uses Edit, `+ Add` under sharp edges, a typed edge, and Save to persist `productEdge` with `source: "human"`.
- `edge-cancel` discards the draft. It is not asserted yet.

## How to get to it (user POV)

- The `App Goals` and `Product Edge` panels on the dashboard (`/`). They need a product spec, so they show `No product spec yet…` until a run has happened.

## Driving it with Playwright and journey.mjs

Preconditions:

- A product spec for the bench store exists: `$WS/product-specs/127-0-0-1-<benchPort>.json`. The journey calls `ensureRun`.

Steps:

- **Run the journey.** Run `node .claude/skills/verify/scripts/journey.mjs goals-and-edge`.
- **View the goals.** `panel(page, "App Goals")` shows every string in the spec's `appGoals`. The scripted discovery writes `A shopper can find an item and add it to the cart`.
- **Add a goal.** Inside the panel, choose `Edit` and then `+ Add goal`, fill the last `textbox` with a unique goal, and choose `Save`. The goal is listed.
- **Check the goal persisted.** The spec file's `appGoals` includes the goal, and it is still listed after `page.reload()`.
- **Declare an edge.** Inside `panel(page, "Product Edge")`, choose `Edit` and the first `+ Add` (sharp edges), fill the last input whose placeholder matches `/keyboard-first/`, and choose `Save`. The edge is listed.
- **Check the edge persisted.** The spec file's `productEdge.source` is `"human"`, and `productEdge.sharpEdges` includes the edge. It is still listed after a reload.

## Gotchas

- The spec file name comes from `BASE_URL`'s host with every non-alphanumeric character replaced by `-`. For example, `127.0.0.1:39487` becomes `127-0-0-1-39487.json`.
- Both panels have `Edit`, `Save`, and `Cancel` buttons, and so does Personas. Unscoped `getByRole("button", { name: "Save" })` is ambiguous.
- A declared edge changes triage: `create_issue` gains an `edge_risk` field. The scripted triage ignores it. With a real model, later runs may label issues `edge-risk`.
- The journey leaves its goal and edge in the workspace. They are harmless to other journeys, and `down.sh` deletes the workspace.
