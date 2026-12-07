# bench/gold — hand-labeled findings

Findings from real `npm run bench` runs, each labeled by hand with the seeded
bugs it reports. They are the reference that `npm run bench:agreement`
(`bench/agreement.ts`) checks the bench's two scorers against: the LLM judge
(`bench/judge.ts`) and the keyword matcher (`bench/score.ts`).

- `store.json`: findings against the store app (`bench/labels.json`)
- `forms.json`: findings against the forms app (`bench/labels-forms.json`)

Each run records the model that explored the app and the conditions it ran
under. Each finding keeps the title, category and body exactly as the run
wrote them, plus:

| Field | Meaning |
|---|---|
| `labels` | Seeded bugs the finding reports. |
| `maybe` | Seeded bugs it touches on without clearly reporting. A scorer may count them or not; agreement leaves these pairs out. |
| `why` | One line on the call, so it can be checked. |

## Labeling rules

A finding reports a seeded bug only when it describes the defect itself: the
same broken behavior, on the screen where the bug is, observed there or
clearly shown by what the tester did. The judge's system prompt states the
same rule (`JUDGE_SYSTEM_PROMPT` in `bench/judge.ts`).

- Sharing words is not enough. A finding about the admin page's reset button
  does not report `admin-unprotected` unless it says the page needs no sign-in.
- The opposite observation does not count. "The browser stopped my empty
  submit" is not `empty-email-accepted`, which is the server accepting it.
- A blocked or untested action does not count. A Delete that safe mode
  blocked is not `delete-no-confirm`.
- A suggestion is not a report. "A help page would help" is not
  `broken-help-link`.
- Measured evidence counts. An axe `image-alt` finding on `/` reports
  `missing-alt-text`. An axe `color-contrast` finding on the `/` and `/cart`
  buttons reports `low-contrast`: Buy featured item and Checkout share the
  `.buy` style.
- A finding whose main subject is something else, but which states the defect
  plainly ("light grey text on a light grey background"), reports it. One that
  only calls the button "faint" or "looks disabled" in passing goes in `maybe`.

## Adding runs

Label every finding of a run, not only the ones that look relevant: the
agreement figures count the findings a scorer wrongly matches, too. After a
`npm run bench`, the run's findings are in
`logs/bench/<variant>_<runId>/findings/<runId>/`. Append the run to the
variant's file with `runId`, `model`, `conditions` and its findings. The
tests in `bench/__tests__/agreement.test.ts` check every label id exists and
every finding has a reason.

## Latest agreement

`npm run bench:agreement` with `AGREEMENT_REPEAT=3`, judge `claude-haiku-5-5`,
on 19 runs and 136 findings (2026-12-07). Store and forms are reported apart;
the ranges below cover both variants and the three passes.

| | Judge | Keyword |
|---|---:|---:|
| Detected or not, per run and seeded bug | 98–100% | 71–81% |
| Precision: findings counted for a seeded bug that report it | 98–100% | 33–38% |
| Average error in a run's detection rate | 0–4 pt | 19–26 pt |

The one disagreement: in one pass of three, the judge counted a finding about
using the reset on `/admin` as `admin-unprotected`. The hand label says no,
because the finding does not report the missing sign-in.
