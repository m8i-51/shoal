/**
 * form-validation.ts — the browser's own form checks, as a browser agent meets them.
 *
 * `required`, `type="email"`, `pattern`, `min` / `max` and length limits make
 * the browser stop a submit before anything reaches the server. An agent then
 * sees the browser's bubble, reports that the form stops an empty submit, and
 * never learns whether the server checks the same thing: in five bench runs of
 * the forms app, no agent found that the server accepts a ticket with no email.
 *
 * This module reads which fields the browser rejects, so a click on a submit
 * button can say that the browser stopped it. It also turns the checks off for
 * one submit, so `submit_without_browser_validation` can show what the server
 * does with the same input. Only the browser's built-in checks are skipped:
 * the submit event still fires, so checks the app runs in its own JavaScript
 * run as usual.
 */
import type { Locator } from "playwright";
import { wrapUntrusted } from "./untrusted";

/** At most this many rejected fields are listed. */
export const MAX_INVALID_FIELDS = 8;

export const NO_VALIDATE_SUBMIT_TOOL = "submit_without_browser_validation";

export interface InvalidField {
  /** The field's name, id, aria-label or placeholder. Page-authored text. */
  field: string;
  problems: string[];
}

export interface SubmitControlState {
  /** The control is a submit button (or submit / image input) of a <form>. */
  submitsForm: boolean;
  /** The form or the button already turns the checks off (novalidate / formnovalidate). */
  validationOff: boolean;
  /** Fields the browser rejects right now. */
  invalid: InvalidField[];
}

/**
 * Runs in the page (`Locator.evaluate`), so it must not refer to anything
 * outside its own body. Exported so it can be tested with plain objects.
 */
export function readSubmitControlInPage(el: Element, max: number): SubmitControlState {
  const ctrl = el.closest("button, input") as HTMLButtonElement | HTMLInputElement | null;
  const form = ctrl ? ctrl.form : null;
  if (!ctrl || !form || (ctrl.type !== "submit" && ctrl.type !== "image")) {
    return { submitsForm: false, validationOff: false, invalid: [] };
  }
  const flags: [keyof ValidityState, string][] = [
    ["valueMissing", "required but empty"],
    ["typeMismatch", "not a valid value for its type"],
    ["patternMismatch", "does not match its pattern"],
    ["tooShort", "shorter than its minimum length"],
    ["tooLong", "longer than its maximum length"],
    ["rangeUnderflow", "below its minimum"],
    ["rangeOverflow", "above its maximum"],
    ["stepMismatch", "not on its allowed step"],
    ["badInput", "not a value the field can hold"],
    ["customError", "rejected by the page's own setCustomValidity check"],
  ];
  const invalid: InvalidField[] = [];
  for (const node of Array.from(form.elements)) {
    const f = node as HTMLInputElement;
    if (!f.willValidate || !f.validity || f.validity.valid) continue;
    const problems = flags
      .filter(([flag]) => f.validity[flag])
      .map(([flag, text]) => (flag === "typeMismatch" ? `not a valid ${f.type}` : text));
    const field =
      f.getAttribute("name") || f.id || f.getAttribute("aria-label") || f.getAttribute("placeholder") || f.tagName.toLowerCase();
    invalid.push({ field: field.slice(0, 60), problems: problems.length > 0 ? problems : ["invalid"] });
    if (invalid.length >= max) break;
  }
  return { submitsForm: true, validationOff: form.noValidate || ctrl.formNoValidate, invalid };
}

/**
 * Runs in the page. Sets the `novalidate` of the control's form and returns
 * what it was, or null when the control has no form.
 */
export function setFormNoValidateInPage(el: Element, off: boolean): boolean | null {
  const ctrl = el.closest("button, input") as HTMLButtonElement | HTMLInputElement | null;
  const form = ctrl ? ctrl.form : null;
  if (!form) return null;
  const previous = form.noValidate;
  form.noValidate = off;
  return previous;
}

/** What the browser would do if `target` were clicked now; null when it cannot be read. */
export async function readSubmitControl(target: Locator, timeout = 2000): Promise<SubmitControlState | null> {
  try {
    return await target.evaluate(readSubmitControlInPage, MAX_INVALID_FIELDS, { timeout });
  } catch {
    return null;
  }
}

/**
 * Click `target` with the browser's checks off for its form, then turn them
 * back on if the form is still on the page (a JavaScript submit keeps it).
 */
export async function clickWithoutBrowserValidation(target: Locator, timeout = 5000): Promise<void> {
  const handle = await target.elementHandle({ timeout });
  if (!handle) throw new Error("The submit control is no longer on the page");
  try {
    const previous = await handle.evaluate(setFormNoValidateInPage, true);
    try {
      await handle.click({ timeout });
    } finally {
      if (previous === false) await handle.evaluate(setFormNoValidateInPage, false).catch(() => {});
    }
  } finally {
    await handle.dispose().catch(() => {});
  }
}

export function formatInvalidFields(invalid: InvalidField[]): string {
  return invalid.map((f) => `- ${f.field}: ${f.problems.join(", ")}`).join("\n");
}

/** True when clicking this control makes the browser stop the submit. */
export function browserWouldBlockSubmit(state: SubmitControlState | null): state is SubmitControlState {
  return Boolean(state?.submitsForm && !state.validationOff && state.invalid.length > 0);
}

/**
 * Appended to a click's result when the browser stopped the submit. Points at
 * the tool only when the agent has it.
 */
export function browserBlockedHint(state: SubmitControlState | null, toolOffered: boolean): string {
  if (!browserWouldBlockSubmit(state)) return "";
  const lines = [
    "",
    "The browser's own form checks reject these fields, so the browser stopped this submit before it reached the server:",
    wrapUntrusted("form fields", formatInvalidFields(state.invalid)),
  ];
  if (toolOffered) {
    lines.push(
      `Whether the server checks the same thing is still unknown. To find out, submit once with ${NO_VALIDATE_SUBMIT_TOOL} on the same button.`,
    );
  }
  return lines.join("\n");
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`.slice(0, 200);
  } catch {
    return "";
  }
}

/** The tool's result once the submit went through. */
export function formatNoValidateSubmitResult(
  state: SubmitControlState,
  target: string,
  urlBefore: string,
  urlAfter: string,
): string {
  if (state.validationOff) {
    return `Submitted "${target}". The browser's checks were already off for this form (novalidate), so this was an ordinary submit.`;
  }
  if (state.invalid.length === 0) {
    return (
      `Submitted "${target}". The browser had nothing to reject in this form, so this was an ordinary submit. ` +
      `To test the server's checks, first put in a value the browser rejects (leave a required field empty, ` +
      `type an email without @), then use ${NO_VALIDATE_SUBMIT_TOOL} again.`
    );
  }
  const page = `page: ${pathOf(urlBefore)} → ${pathOf(urlAfter)}`;
  return [
    `Submitted "${target}" with the browser's own form checks off. The browser would have stopped it because of:`,
    wrapUntrusted("form fields", `${formatInvalidFields(state.invalid)}\n${page}`),
    "Look at what the app did. If it saved or accepted the input anyway, the server does not check it: report that as a bug, " +
      "with the values you submitted. If the app showed its own error message, it checks the input as it should.",
  ].join("\n");
}
