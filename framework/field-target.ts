import type { Locator, Page } from "playwright";

/** How the agent names a form field: its label, an accessibility-tree ref, or both. */
export type FieldTarget = { label?: string; ref?: string };

export type FieldControl = "text" | "select";

export function fieldTargetHasTarget(target: FieldTarget): boolean {
  return Boolean(target.ref?.trim() || target.label?.trim());
}

export function fieldTargetHint(target: FieldTarget): string {
  const label = target.label?.trim();
  if (label) return label;
  const ref = target.ref?.trim();
  return ref ? `ref=${ref}` : "(no label or ref)";
}

/**
 * Places to look for the field, tried in order. The ref comes first because it
 * names one element. The group lookup comes last: it reaches a field whose only
 * name is the <legend> of its <fieldset> (Redmine's issue Notes box), which no
 * label lookup finds.
 */
export function fieldCandidates(page: Page, target: FieldTarget, control: FieldControl): Locator[] {
  const out: Locator[] = [];
  const ref = target.ref?.trim();
  if (ref) out.push(page.locator(`aria-ref=${ref}`));

  const label = target.label?.trim();
  if (!label) return out;

  const tags = control === "text" ? "input, textarea" : "select";
  const role = control === "text" ? "textbox" : "combobox";
  const byContainer = page
    .locator("div")
    .filter({ has: page.locator("label", { hasText: label }) })
    .locator(tags)
    .first();
  const byAriaLabel = page.getByLabel(label, { exact: false });
  const byGroup = page.getByRole("group", { name: label }).getByRole(role).first();

  switch (control) {
    case "text":
      out.push(byContainer, page.getByPlaceholder(label, { exact: false }), byAriaLabel, byGroup);
      break;
    case "select":
      out.push(byAriaLabel, byContainer, byGroup);
      break;
    default: {
      const _exhaustive: never = control;
      return _exhaustive;
    }
  }
  return out;
}
