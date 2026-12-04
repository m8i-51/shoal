# Hall of Issues

The Hall lists every finding from every run in one place. A user can search titles and bodies, filter by category, export all findings as JSON, and jump from a finding to the run that produced it.

## Sub-features

- `hall-open` opens the Hall and shows `<n> findings` for all findings across runs.
- `hall-search` narrows the cards to findings whose title or body contains the query, case-insensitively.
- `hall-search-empty` shows `No results matching your search.` for a query with no match.
- `hall-filter` keeps only the chosen category (`ux`, `bug`, `feature-request`, `goal-gap`). `All` resets the filter.
- `hall-export` downloads `shoal-findings-<ts>.json` containing every finding.
- `hall-run-link` opens `/runs/<runId>` from a card's run id button.
- `hall-duplicates` shows the cross-run duplicates section. It is not asserted: it needs similar findings in two or more runs.

## How to get to it (user POV)

- The `Hall` link in the top header, from any page.
- The `/hall` URL directly.

## Driving it with Playwright and journey.mjs

Preconditions:

- At least one finished run with findings in the workspace. The journey calls `ensureRun`, which makes a terminal run if there is none.

Steps:

- **Run the journey.** Run `node .claude/skills/verify/scripts/journey.mjs hall-of-issues`.
- **Open the Hall.** Choose `Hall`: `getByRole("button", { name: "Hall", exact: true })`. The URL ends in `/hall`, the heading `Hall of Issues` appears, and the text `<n> findings` matches the length of `/api/findings`.
- **Search.** Fill `getByPlaceholder("Search findings…")` with `tiny store`. The number of `h2` card titles equals the number of API findings whose title or body contains `tiny store`.
- **Search with no match.** Fill the search with `zz-no-such-finding`. `No results matching your search.` appears. Clear the search.
- **Filter by category.** Choose `getByRole("button", { name: "ux", exact: true })`. The card count equals the number of API findings with category `ux`. Choose `All` to reset.
- **Export.** Choose `Export JSON` and wait for the download. The saved `export.json` contains every finding id that `/api/findings` lists.
- **Follow a run link.** Choose the button named after a finding's `runId`. The URL becomes `/runs/<runId>`.

## Gotchas

- The filter buttons come from the categories present in the data. A category with no findings has no button.
- Card dates use the `ja-JP` locale even when the UI language is English (`toLocaleDateString("ja-JP")`).
- "Load" (import) accepts only `raw.githubusercontent.com` and `gist.githubusercontent.com` and fetches through the server. Do not drive it without network approval.
- Clicking a card toggles its expanded body. Click the run id button itself to navigate.
