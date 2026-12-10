import type { Locator, Page } from "playwright";

const ROLE_WORDS = /\b(buttons?|links?|tabs?|icons?|menus?|items?|checkboxes?|dialogs?|modals?|overlays?|tooltips?)\b/gi;
const JP_ROLE_WORDS = /ボタン|リンク|タブ|アイコン|メニュー|ダイアログ|モーダル|オーバーレイ/g;

const CLICKABLE_ROLES = [
  "button",
  "link",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "checkbox",
  "radio",
  "switch",
  "option",
  "treeitem",
  "combobox",
] as const;

const SNAPSHOT_CLICKABLE = new Set<string>([...CLICKABLE_ROLES, "img", "generic", "searchbox", "textbox"]);

function addCandidate(out: string[], value: string): void {
  const t = value.replace(/\s+/g, " ").trim();
  if (t && !out.includes(t)) out.push(t);
}

/** エージェントの説明文から、accessible name になりそうな短い候補を先に返す */
export function clickNameCandidates(description: string): string[] {
  const trimmed = description.trim();
  if (!trimmed) return [];
  const out: string[] = [];

  for (const m of trimmed.matchAll(/["'「『]([^"'」』]+)["'」』]/g)) {
    addCandidate(out, m[1]);
  }

  const beforeOn = trimmed.split(/\s+(?:on|in|of)\s+the\s+/i)[0] ?? trimmed;
  const noParens = beforeOn.replace(/[（(][^）)]*[）)]/g, " ");
  const noRoles = noParens.replace(ROLE_WORDS, " ").replace(JP_ROLE_WORDS, " ");
  addCandidate(out, noRoles);
  addCandidate(out, noParens);
  for (const m of beforeOn.matchAll(/[（(]([^）)]+)[）)]/g)) {
    addCandidate(out, m[1]);
  }
  addCandidate(out, beforeOn);
  addCandidate(out, trimmed);
  return out;
}

export function extractAriaRef(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const tagged = trimmed.match(/\[ref=([A-Za-z]\w*)\]/);
  if (tagged) return tagged[1];
  const assigned = trimmed.match(/(?:^|\s)ref=([A-Za-z]\w*)(?:\s|$)/);
  if (assigned) return assigned[1];
  if (/^e\d+$/i.test(trimmed)) return trimmed;
  return undefined;
}

function scoreAccessibleName(name: string, description: string, candidates: string[]): number {
  const n = name.trim().toLowerCase();
  const d = description.trim().toLowerCase();
  if (!n) return 0;

  for (const c of candidates) {
    if (n === c.trim().toLowerCase()) return 200 + n.length;
  }
  if (d.includes(n)) {
    if (n.length <= 1 && !candidates.some((c) => c.trim().toLowerCase() === n)) return 0;
    return 80 + n.length;
  }
  for (const c of candidates) {
    const cl = c.trim().toLowerCase();
    if (!cl) continue;
    if (n.includes(cl) || cl.includes(n)) return 40 + Math.min(n.length, cl.length);
  }
  return 0;
}

/** アクセシビリティツリーから、説明に最も合う clickable ノードの ref を返す */
export function bestAriaRefFromSnapshot(snapshot: string, description: string): string | undefined {
  const candidates = clickNameCandidates(description);
  let bestRef: string | undefined;
  let bestScore = 0;

  for (const line of snapshot.split("\n")) {
    const refMatch = line.match(/\[ref=([A-Za-z]\w*)\]/);
    if (!refMatch) continue;
    const roleMatch = line.match(/^\s*-\s+(\S+)/);
    const role = (roleMatch?.[1] ?? "").replace(/:$/, "");
    if (role && !SNAPSHOT_CLICKABLE.has(role)) continue;
    const nameMatch = line.match(/"([^"]*)"/);
    const name = nameMatch?.[1] ?? "";
    const score = scoreAccessibleName(name, description, candidates);
    if (score === 0) continue;
    const total = score + (SNAPSHOT_CLICKABLE.has(role) ? 10 : 0);
    if (total > bestScore) {
      bestScore = total;
      bestRef = refMatch[1];
    }
  }

  return bestScore >= 50 ? bestRef : undefined;
}

async function firstIfPresent(locator: Locator): Promise<Locator | null> {
  try {
    if ((await locator.count()) === 0) return null;
    return locator.first();
  } catch {
    return null;
  }
}

export function clickToolHasTarget(input: { description?: string; ref?: string }): boolean {
  return Boolean(input.ref?.trim() || input.description?.trim());
}

/** A clickable node read from an ai-mode aria snapshot. */
export type SnapshotClickable = {
  ref: string;
  role: string;
  name: string;
  url: string | null;
  /** Landmark roles that contain the node, outermost first. */
  landmarks: string[];
};

export type ClickTarget =
  | { kind: "found"; locator: Locator }
  | { kind: "ambiguous"; name: string; candidates: SnapshotClickable[] }
  | { kind: "none" };

/** Page chrome: a match inside one of these loses to a match outside them. */
const CHROME_LANDMARKS = new Set(["navigation", "complementary", "banner", "contentinfo"]);
const LANDMARK_ROLES = new Set([...CHROME_LANDMARKS, "main", "region", "form", "search"]);
const MAX_LISTED_CANDIDATES = 8;

function unquote(raw: string): string {
  return raw.replace(/\\(.)/g, "$1");
}

export function parseSnapshotClickables(snapshot: string): SnapshotClickable[] {
  const out: SnapshotClickable[] = [];
  const open: { indent: number; role: string }[] = [];
  let last: { node: SnapshotClickable; indent: number } | null = null;

  for (const line of snapshot.split("\n")) {
    const m = line.match(/^(\s*)-\s+(\/url|[a-z]+)(.*)$/);
    if (!m) continue;
    const indent = m[1].length;
    const role = m[2];
    const rest = m[3];

    if (role === "/url") {
      if (last && indent > last.indent) last.node.url = unquote(rest.replace(/^:\s*/, "").replace(/^"(.*)"$/, "$1"));
      continue;
    }
    while (open.length > 0 && open[open.length - 1].indent >= indent) open.pop();
    if (last && indent <= last.indent) last = null;
    const ref = rest.match(/\[ref=([A-Za-z]\w*)\]/)?.[1];
    if (ref && (CLICKABLE_ROLES as readonly string[]).includes(role)) {
      const name = unquote(rest.match(/^\s*"((?:[^"\\]|\\.)*)"/)?.[1] ?? "");
      const node: SnapshotClickable = { ref, role, name, url: null, landmarks: open.filter((o) => LANDMARK_ROLES.has(o.role)).map((o) => o.role) };
      out.push(node);
      last = { node, indent };
    }
    open.push({ indent, role });
  }
  return out;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Several elements share the accessible name. Keep the ones that do different
 * things (a link's url decides that), prefer one outside page chrome, and give
 * up rather than guess when more than one is left.
 */
async function disambiguate(page: Page, role: string, name: string, matches: Locator): Promise<ClickTarget> {
  const exact = page.getByRole(role as (typeof CLICKABLE_ROLES)[number], { name, exact: true });
  const exactCount = await countOf(exact);
  if (exactCount === 1) return { kind: "found", locator: exact.first() };

  let snapshot: string;
  try {
    snapshot = await page.ariaSnapshot({ mode: "ai" });
  } catch {
    return { kind: "found", locator: matches.first() };
  }
  const wanted = norm(name);
  const seen = new Set<string>();
  const distinct = parseSnapshotClickables(snapshot)
    .filter((n) => n.role === role && (exactCount > 0 ? norm(n.name) === wanted : norm(n.name).includes(wanted)))
    .filter((n) => {
      const key = n.url ?? n.ref;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  if (distinct.length === 0) return { kind: "found", locator: matches.first() };
  if (distinct.length === 1) return { kind: "found", locator: page.locator(`aria-ref=${distinct[0].ref}`) };
  const inContent = distinct.filter((n) => !n.landmarks.some((l) => CHROME_LANDMARKS.has(l)));
  if (inContent.length === 1) return { kind: "found", locator: page.locator(`aria-ref=${inContent[0].ref}`) };
  return { kind: "ambiguous", name, candidates: distinct.slice(0, MAX_LISTED_CANDIDATES) };
}

async function countOf(locator: Locator): Promise<number> {
  try {
    return await locator.count();
  } catch {
    return 0;
  }
}

export async function resolveClickTarget(
  page: Page,
  input: { description?: string; ref?: string },
): Promise<ClickTarget> {
  const description = input.description?.trim() ?? "";
  const ref = input.ref?.trim() || extractAriaRef(description);

  if (ref) {
    const byRef = await firstIfPresent(page.locator(`aria-ref=${ref}`));
    if (byRef) return { kind: "found", locator: byRef };
  }

  for (const name of clickNameCandidates(description)) {
    for (const role of CLICKABLE_ROLES) {
      const matches = page.getByRole(role, { name });
      const n = await countOf(matches);
      if (n === 1) return { kind: "found", locator: matches.first() };
      if (n > 1) return disambiguate(page, role, name, matches);
    }
    const byText = await firstIfPresent(page.getByText(name, { exact: false }));
    if (byText) return { kind: "found", locator: byText };
  }

  try {
    const snapshot = await page.ariaSnapshot({ mode: "ai", depth: 8 });
    const snapRef = bestAriaRefFromSnapshot(snapshot, description);
    if (snapRef) {
      const bySnap = await firstIfPresent(page.locator(`aria-ref=${snapRef}`));
      if (bySnap) return { kind: "found", locator: bySnap };
    }
  } catch {
    // snapshot が取れなくてもクリック自体は失敗させる
  }

  return { kind: "none" };
}

/** The single element a click would hit, or null when there is none or the name is ambiguous. */
export async function resolveClickLocator(
  page: Page,
  input: { description?: string; ref?: string },
): Promise<Locator | null> {
  const target = await resolveClickTarget(page, input);
  return target.kind === "found" ? target.locator : null;
}

export function describeAmbiguousClick(name: string, candidates: SnapshotClickable[]): string {
  const lines = candidates.map((c) => {
    const where = c.landmarks.length > 0 ? ` (in ${c.landmarks[c.landmarks.length - 1]})` : "";
    const to = c.url ? ` -> ${c.url}` : "";
    return `- ref=${c.ref} ${c.role} "${c.name}"${to}${where}`;
  });
  return [
    `Several elements match "${name}" and do different things, so nothing was clicked.`,
    "Click again with the ref of the one you mean:",
    ...lines,
  ].join("\n");
}

/** The element a click would hit, or an error: nothing matched, or several matches do different things (listed with refs). */
export async function resolveClickLocatorOrThrow(
  page: Page,
  input: { description?: string; ref?: string },
): Promise<Locator> {
  const target = await resolveClickTarget(page, input);
  switch (target.kind) {
    case "found":
      return target.locator;
    case "ambiguous":
      throw new Error(describeAmbiguousClick(target.name, target.candidates));
    case "none": {
      const hint = input.ref?.trim()
        ? `ref=${input.ref.trim()}`
        : (input.description?.trim() || "(no description or ref)");
      throw new Error(`No element matching: ${hint}`);
    }
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}

export async function clickDescribedElement(
  page: Page,
  input: { description?: string; ref?: string },
  timeout = 5000,
): Promise<void> {
  const loc = await resolveClickLocatorOrThrow(page, input);
  await loc.click({ timeout });
}
