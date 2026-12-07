import type { Page } from "playwright";
import { runA11yAudit, type A11yAuditResult, type A11yViolation } from "./a11y-audit";
import type { Finding } from "./types";
import * as log from "./log";

/**
 * Automatic a11y audit — runs axe-core once on every page the browser agents
 * reach, and turns what it measures into findings at the end of the run.
 *
 * `run_a11y_audit` lets an agent ask for the same audit, but in 14 bench runs
 * no agent ever called it, and the seeded missing alt text was never reported.
 * Violations like that are measurable: axe finds them without a model, at no
 * LLM cost, so they no longer depend on a persona deciding to look. (axe
 * accepts a placeholder as an input's name, so placeholder-only fields still
 * depend on an agent noticing.)
 *
 * Only critical and serious violations become findings. Moderate and minor
 * rules (landmarks, heading order) are noisy on most apps and are what an
 * agent's own audit is for.
 */

export const AUTO_AUDIT_IMPACTS: ReadonlySet<string> = new Set(["critical", "serious"]);

/** Upper bound on pages audited in one run, so a site with many routes cannot stall it. */
export const AUTO_AUDIT_MAX_PAGES = 30;

/** Attempts per path before giving up on it for the run. */
const MAX_ATTEMPTS_PER_PATH = 2;

export const A11Y_AUTO_AGENT_ID = "a11y-auto";

const MAX_SELECTOR_LENGTH = 100;
const MAX_SELECTORS_PER_PAGE = 3;

/** `SHOAL_A11Y_AUTO=0` turns the automatic audit off. */
export function isA11yAutoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.SHOAL_A11Y_AUTO ?? "").trim() !== "0";
}

/**
 * Element selectors come from the page's own ids and classes, so they are
 * page-authored text headed for the triage prompt. Keep only characters a CSS
 * selector needs and cap the length.
 */
export function sanitizeSelector(selector: string): string {
  const cleaned = selector
    .replace(/\s+/g, " ")
    .replace(/[^A-Za-z0-9_\-#.:>()[\]="' ,*~+^$|]/g, "")
    .trim();
  return cleaned.length > MAX_SELECTOR_LENGTH ? `${cleaned.slice(0, MAX_SELECTOR_LENGTH)}…` : cleaned;
}

interface PageViolations {
  path: string;
  violations: A11yViolation[];
}

type AuditFn = (page: Page) => Promise<A11yAuditResult>;

async function defaultAudit(page: Page): Promise<A11yAuditResult> {
  // A click may have just started a navigation; axe on a half-loaded page
  // throws or reports on the previous document.
  await page.waitForLoadState("load", { timeout: 5000 }).catch(() => undefined);
  return runA11yAudit(page);
}

export class A11yAutoAudit {
  private readonly claimed = new Set<string>();
  private readonly failures = new Map<string, number>();
  private readonly results: PageViolations[] = [];

  constructor(
    private readonly audit: AuditFn = defaultAudit,
    private readonly maxPages: number = AUTO_AUDIT_MAX_PAGES,
  ) {}

  /** Paths whose audit has finished in this run. */
  get auditedPaths(): string[] {
    return this.results.map((r) => r.path);
  }

  /**
   * Audit `page` if no lane has audited `path` yet in this run. Lanes run
   * concurrently, so the path is claimed synchronously before the first await.
   * A failed audit (a navigation still under way) releases the claim so a
   * later visit can try again, up to a second attempt; a page that fails every
   * time is not retried on every step of every agent.
   */
  async auditPage(page: Page, path: string | null): Promise<void> {
    if (!path || this.claimed.has(path) || this.claimed.size >= this.maxPages) return;
    this.claimed.add(path);
    try {
      const result = await this.audit(page);
      const violations = result.violations.filter((v) => AUTO_AUDIT_IMPACTS.has(v.impact));
      this.results.push({ path, violations });
      log.info(`  [a11y-auto] ${path}: ${violations.length} critical/serious violation type(s)`);
    } catch (e) {
      const attempts = (this.failures.get(path) ?? 0) + 1;
      this.failures.set(path, attempts);
      const message = e instanceof Error ? e.message.split("\n")[0] : String(e);
      if (attempts < MAX_ATTEMPTS_PER_PATH) {
        this.claimed.delete(path);
        log.warn(`  [a11y-auto] audit failed on ${path}, will retry on a later visit: ${message}`);
      } else {
        log.warn(`  [a11y-auto] audit failed on ${path} again, skipping it for this run: ${message}`);
      }
    }
  }

  /**
   * One finding per axe rule, listing every page it failed on. One per rule
   * rather than per page keeps a site-wide problem (a low-contrast nav on
   * every screen) from becoming a pile of near-identical findings for triage.
   */
  buildFindings(runId: string, now: Date = new Date()): Finding[] {
    const byRule = new Map<string, { violation: A11yViolation; pages: { path: string; nodes: string[] }[] }>();
    for (const { path, violations } of this.results) {
      for (const v of violations) {
        const entry = byRule.get(v.id) ?? { violation: v, pages: [] };
        entry.pages.push({ path, nodes: v.nodes });
        byRule.set(v.id, entry);
      }
    }

    const stamp = now.getTime();
    const findings: Finding[] = [];
    for (const [ruleId, { violation, pages }] of byRule) {
      const pageLines = pages
        .sort((a, b) => a.path.localeCompare(b.path))
        .map(({ path, nodes }) => {
          const shown = nodes.slice(0, MAX_SELECTORS_PER_PAGE).map(sanitizeSelector).filter(Boolean);
          const more = nodes.length > shown.length ? ` (+${nodes.length - shown.length} more)` : "";
          return `- ${path}: ${shown.length > 0 ? shown.join(", ") : "(element not identified)"}${more}`;
        });
      const pageCount = pages.length === 1 ? "1 page" : `${pages.length} pages`;
      findings.push({
        id: `${A11Y_AUTO_AGENT_ID}_${ruleId}_${stamp}`,
        runId,
        agentId: A11Y_AUTO_AGENT_ID,
        agentName: "Accessibility audit (axe-core)",
        role: "Automated WCAG check run on every page the agents visited",
        title: `${violation.description} (axe rule ${ruleId}, ${pageCount})`,
        body: [
          `axe-core reported this ${violation.impact} WCAG violation (rule ${ruleId}) when shoal audited each page the agents reached.`,
          "",
          "Pages and affected elements:",
          ...pageLines,
          "",
          `Rule reference: ${violation.helpUrl}`,
        ].join("\n"),
        category: "bug",
        timestamp: now.toISOString(),
      });
    }
    return findings;
  }
}
