import type { Page } from "playwright";

export interface ConsoleEntry {
  type: "error" | "warning" | "info" | "log";
  text: string;
  timestamp: string;
}

export interface NetworkError {
  url: string;
  method: string;
  status: number | null;
  errorText: string;
  timestamp: string;
}

export interface ObservationState {
  consoleLogs: ConsoleEntry[];
  networkErrors: NetworkError[];
  previousSnapshot: string | null;
}

export function setupObservation(page: Page): ObservationState {
  const state: ObservationState = { consoleLogs: [], networkErrors: [], previousSnapshot: null };

  page.on("console", (msg) => {
    const type = msg.type() as ConsoleEntry["type"];
    if (type === "error" || type === "warning") {
      state.consoleLogs.push({ type, text: msg.text(), timestamp: new Date().toISOString() });
    }
  });

  page.on("requestfailed", (request) => {
    state.networkErrors.push({
      url: request.url(),
      method: request.method(),
      status: null,
      errorText: request.failure()?.errorText ?? "unknown",
      timestamp: new Date().toISOString(),
    });
  });

  page.on("response", (response) => {
    if (response.status() >= 400 && !response.url().includes("/_next/")) {
      state.networkErrors.push({
        url: response.url(),
        method: response.request().method(),
        status: response.status(),
        errorText: `HTTP ${response.status()}`,
        timestamp: new Date().toISOString(),
      });
    }
  });

  return state;
}

export function getRecentConsoleLogs(state: ObservationState, limit = 10): ConsoleEntry[] {
  return state.consoleLogs.slice(-limit);
}

export function getRecentNetworkErrors(state: ObservationState, limit = 10): NetworkError[] {
  return state.networkErrors.slice(-limit);
}

export async function readPageText(page: Page, maxLength = 2000): Promise<string> {
  const text = await page.evaluate(() => {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          const el = node.parentElement;
          if (!el) return NodeFilter.FILTER_REJECT;
          const style = window.getComputedStyle(el);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            parseFloat(style.opacity) === 0
          ) {
            return NodeFilter.FILTER_REJECT;
          }
          return node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      }
    );
    const texts: string[] = [];
    let group: HTMLOptGroupElement | null = null;
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const t = node.textContent?.trim();
      if (!t) continue;
      // An option's group label is an attribute, not text: without it one
      // person listed under two groups reads as two people.
      const parent = node.parentElement?.closest("option")?.parentElement;
      const nextGroup = parent instanceof HTMLOptGroupElement ? parent : null;
      if (nextGroup && nextGroup !== group) texts.push(`[${nextGroup.label}]`);
      group = nextGroup;
      texts.push(t);
    }
    return texts.join("\n");
  });
  return text.length > maxLength ? text.slice(0, maxLength) + "\n...(truncated)" : text;
}

export async function saveSnapshotBeforeAction(page: Page, state: ObservationState): Promise<void> {
  try {
    state.previousSnapshot = await page.ariaSnapshot({ mode: "ai", depth: 6 });
  } catch {
    // ignore errors during navigation
  }
}

function normalizeAriaLine(line: string): string {
  return line.trim().replace(/\[ref=\w+\]/g, "").trim();
}

function lcsDiff(oldLines: string[], newLines: string[]): { added: string[]; removed: string[] } {
  const m = oldLines.length;
  const n = newLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = oldLines[i - 1] === newLines[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const added: string[] = [];
  const removed: string[] = [];
  let i = m, j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
      i--; j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      added.unshift(newLines[j - 1]);
      j--;
    } else {
      removed.unshift(oldLines[i - 1]);
      i--;
    }
  }
  return { added, removed };
}

export async function getDiffFromSnapshot(page: Page, state: ObservationState, maxLength = 2000): Promise<string> {
  if (!state.previousSnapshot) return "(no previous snapshot)";

  let currentSnapshot: string;
  try {
    currentSnapshot = await page.ariaSnapshot({ mode: "ai", depth: 6 });
  } catch {
    return "(failed to get snapshot)";
  }

  const oldLines = state.previousSnapshot.split("\n").map(normalizeAriaLine).filter(Boolean);
  const newLines = currentSnapshot.split("\n").map(normalizeAriaLine).filter(Boolean);

  const { added, removed } = lcsDiff(oldLines, newLines);

  if (added.length === 0 && removed.length === 0) return "no changes";

  const parts: string[] = [];
  if (added.length > 0) parts.push(`added:\n${added.map((l) => `+ ${l}`).join("\n")}`);
  if (removed.length > 0) parts.push(`removed:\n${removed.map((l) => `- ${l}`).join("\n")}`);

  const result = parts.join("\n\n");
  return result.length > maxLength ? result.slice(0, maxLength) + "\n...(省略)" : result;
}

/** The options of one native <select> that has <optgroup>s, in order. */
export type SelectGrouping = { options: { name: string; group: string | null }[] };

const OPTION_LINE = /^(\s*)- option(?: "((?:[^"\\]|\\.)*)")?(?=[\s:]|$)/;
const normName = (s: string) => s.replace(/\s+/g, " ").trim();
const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * Playwright's aria snapshot lists a select's options with no trace of their
 * <optgroup>. Put each run of grouped options under a `group "<label>"` line,
 * matching a select to its snapshot block by the sequence of option names.
 */
export function annotateOptionGroups(snapshot: string, selects: SelectGrouping[]): string {
  if (selects.length === 0) return snapshot;
  const lines = snapshot.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const first = lines[i].match(OPTION_LINE);
    if (!first) {
      out.push(lines[i++]);
      continue;
    }
    const indent = first[1];
    const block: { line: string; name: string }[] = [];
    while (i < lines.length) {
      const m = lines[i].match(OPTION_LINE);
      if (!m || m[1] !== indent) break;
      block.push({ line: lines[i], name: normName((m[2] ?? "").replace(/\\(.)/g, "$1")) });
      i++;
    }
    const names = block.map((b) => b.name);
    const select = selects.find((s) =>
      s.options.length === names.length && s.options.every((o, k) => normName(o.name) === names[k]));
    if (!select) {
      out.push(...block.map((b) => b.line));
      continue;
    }
    let group: string | null = null;
    block.forEach((b, k) => {
      const g = select.options[k].group;
      if (g !== null && g !== group) out.push(`${indent}- group ${quote(g)}:`);
      group = g;
      out.push(g === null ? b.line : `  ${b.line}`);
    });
  }
  return out.join("\n");
}

async function readSelectGroupings(page: Page): Promise<SelectGrouping[]> {
  try {
    return await page.evaluate(() =>
      Array.from(document.querySelectorAll("select"))
        .filter((s) => s.querySelector("optgroup"))
        .map((s) => ({
          options: Array.from(s.options).map((o) => ({
            name: o.label,
            group: o.parentElement instanceof HTMLOptGroupElement ? o.parentElement.label : null,
          })),
        })),
    );
  } catch {
    return [];
  }
}

export async function readAccessibilityTree(page: Page, maxLength = 3000, depth = 6): Promise<string> {
  const raw = await page.ariaSnapshot({ mode: "ai", depth });
  const snapshot = raw.split("\n").some((l) => OPTION_LINE.test(l))
    ? annotateOptionGroups(raw, await readSelectGroupings(page))
    : raw;
  return snapshot.length > maxLength ? snapshot.slice(0, maxLength) + "\n...(省略)" : snapshot;
}

export function buildObservationWarning(state: ObservationState): string | null {
  const errors = state.consoleLogs.filter((m) => m.type === "error");
  const fatalNetErrors = state.networkErrors.filter((e) => e.status === null || e.status >= 500);

  if (errors.length === 0 && fatalNetErrors.length === 0) return null;

  const parts: string[] = ["[observation] issues detected:"];
  if (errors.length > 0) {
    parts.push(`JS errors: ${errors.slice(-3).map((e) => e.text).join(" | ")}`);
  }
  if (fatalNetErrors.length > 0) {
    parts.push(`network errors: ${fatalNetErrors.slice(-3).map((e) => `${e.method} ${new URL(e.url).pathname} (${e.errorText})`).join(" | ")}`);
  }
  return parts.join("\n");
}
