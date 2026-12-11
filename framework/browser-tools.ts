/**
 * browser-tools.ts — the tool layer a browser agent drives the page through.
 *
 * Extracted from run.ts so the switch that actually touches the target app is
 * testable in isolation: everything it needs arrives in `BrowserToolContext`
 * (page, timings, trackers, screenshot fn, app-tool executor), rather than
 * being read from module-level state in the runner.
 *
 * Two invariants live here:
 * - every result derived from the target app goes through `wrapUntrusted`, so
 *   the agent can tell page content from its own instructions (see untrusted.ts)
 * - password values never reach the log or the LLM in the clear (see redact.ts)
 */
import type { Page } from "playwright";
import type { ShoalMode } from "./guardrails";
import { guardSafeBrowserClick } from "./guardrails";
import { clickToolHasTarget, resolveClickLocatorOrThrow } from "./click-target";
import {
  NO_VALIDATE_SUBMIT_TOOL,
  browserBlockedHint,
  clickWithoutBrowserValidation,
  formatNoValidateSubmitResult,
  readSubmitControl,
} from "./form-validation";
import { selectDescribedOption } from "./select-target";
import { fieldCandidates, fieldTargetHasTarget, fieldTargetHint } from "./field-target";
import { hashContent } from "./page-cache";
import { runA11yAudit, formatAuditForAgent } from "./a11y-audit";
import { saveFindingTraceChunk, traceAgentZipPath } from "./trace-chunk";
import { resolveIssueId, type IssueIdentifier } from "./issue-id";
import { saveFinding, getSwarmSignals, runLog } from "./findings";
import { redactFillResultText, redactToolInput, isPasswordLabel, REDACTED_SECRET } from "./redact";
import { registerSecret } from "./trace-scrub";
import { wrapUntrusted } from "./untrusted";
import {
  getRecentConsoleLogs,
  getRecentNetworkErrors,
  readPageText,
  readAccessibilityTree,
  saveSnapshotBeforeAction,
  getDiffFromSnapshot,
  type ObservationState,
} from "./observation";
import type { Scenario, ScenarioOutcome } from "./scenario-designer";
import type { ClosedIssue } from "./trackers/types";
import type { Finding, RegressionCheck } from "./types";
import type { PersonaInformation } from "./persona-contract";
import type { ReadLimits, RunTimings } from "./run-config";
import { neutralizeMentions } from "./mentions";
import { ISSUE_CATEGORIES, isIssueCategory } from "./issue-category";
import * as log from "./log";

export const VALID_CATEGORIES: readonly string[] = ISSUE_CATEGORIES;

/** Tools whose result is worth sending back with a fresh screenshot. */
export const TOOLS_THAT_SEND_SCREENSHOT = new Set(["navigate", "post_feedback", "view_screen", NO_VALIDATE_SUBMIT_TOOL]);

/**
 * Whether this agent has submit_without_browser_validation: not in read-only
 * mode (agent-tools.ts `browserTools`) and not for first-run personas, whose
 * tool set is FIRST_RUN_BROWSER_TOOL_NAMES.
 */
function offersNoValidateSubmit(ctx: Pick<BrowserToolContext, "mode" | "information">): boolean {
  return ctx.mode !== "read-only" && ctx.information !== "first-run";
}

export interface BrowserAction {
  timestamp: string;
  tool: string;
  input: Record<string, unknown>;
  screenshotPath: string | null;
  durationMs: number;
}

export interface BrowserAgentLog {
  agentName: string;
  persona: string;
  startedAt: string;
  completedAt: string | null;
  status: "completed" | "error" | "iteration_limit";
  iterations: number;
  /** The action budget this agent was given (`iterations` is how much of it was used). */
  maxIterations: number;
  actions: BrowserAction[];
  visitedPaths: string[];
  feedbacksSaved: { title: string; category: string; findingId: string }[];
  regressionChecks: RegressionCheck[];
  error: string | null;
  information?: "first-run";
}

export interface Screenshot {
  base64: string;
  filePath: string;
}

/** Only the tracker calls this layer makes — narrower than the full tracker set. */
export interface BrowserToolTrackers {
  createIssue: (title: string, body: string, labels: string[]) => Promise<string | null>;
  commentOnIssue: (issueId: IssueIdentifier, body: string) => Promise<unknown>;
}

export interface BrowserToolContext {
  page: Page;
  agentId: string;
  agentLog: BrowserAgentLog;
  observation: ObservationState;
  scenarioOutcomes: ScenarioOutcome[];
  /** Page-content hashes from previous runs, keyed by path. */
  cachedHashes: Record<string, string>;
  /** Hashes observed in this run; written back by the caller. */
  pageHashUpdates: Record<string, string>;
  scenario?: Scenario;
  closedIssues: ClosedIssue[];
  baseUrl: string;
  mode: ShoalMode;
  traceEnabled: boolean;
  runId: string;
  timings: RunTimings;
  readLimits: ReadLimits;
  takeScreenshot: (page: Page, label: string) => Promise<Screenshot>;
  /** Target-config API tool executor, used for any tool this switch does not own. */
  executeAppTool: (toolName: string, input: Record<string, unknown>, agentId: string) => Promise<unknown>;
  trackers: BrowserToolTrackers;
  information?: PersonaInformation;
}

export interface BrowserToolResult {
  text: string;
  screenshot: Screenshot | null;
  sendToClaude: boolean;
}

export async function executeBrowserTool(
  toolName: string,
  input: Record<string, unknown>,
  ctx: BrowserToolContext,
): Promise<BrowserToolResult> {
  const { page, agentId, agentLog, observation, timings, readLimits } = ctx;
  const startedAt = Date.now();
  let resultText: string;
  let screenshot: Screenshot | null = null;
  let isError = false;

  try {
    switch (toolName) {
      case "view_screen": {
        screenshot = await ctx.takeScreenshot(page, "view_screen");
        resultText = "Current screen.";
        break;
      }
      case "navigate": {
        const { path: navPath } = input as { path: string };
        await saveSnapshotBeforeAction(page, observation);
        await page.goto(`${ctx.baseUrl}${navPath}`, { waitUntil: "load", timeout: 15000 });
        await page.waitForTimeout(timings.afterNavigateMs);
        screenshot = await ctx.takeScreenshot(page, `navigate_${navPath.replace(/\//g, "_")}`);
        agentLog.visitedPaths.push(navPath);
        // ページコンテンツハッシュで差分検出
        try {
          const content = await page.innerText("body", { timeout: 2000 });
          const h = hashContent(content);
          const unchanged = ctx.cachedHashes[navPath] && ctx.cachedHashes[navPath] === h;
          ctx.pageHashUpdates[navPath] = h;
          resultText = unchanged
            ? `Navigated to ${navPath} (page content unchanged since last run — consider exploring a different area)`
            : `Navigated to ${navPath}`;
        } catch {
          resultText = `Navigated to ${navPath}`;
        }
        break;
      }
      case "click": {
        const { description, ref } = input as { description?: string; ref?: string };
        if (!clickToolHasTarget({ description, ref })) {
          resultText = "click: missing description or ref";
          break;
        }
        const guard = await guardSafeBrowserClick(page, description ?? "", ctx.mode, ref);
        if (!guard.allowed) {
          log.info(`  [guardrails] blocked click: ${description ?? ref}`);
          screenshot = await ctx.takeScreenshot(page, `blocked_click_${String(description ?? ref).slice(0, 20)}`);
          resultText = guard.message;
          break;
        }
        await saveSnapshotBeforeAction(page, observation);
        const target = await resolveClickLocatorOrThrow(page, { description, ref });
        // Read before the click: afterwards the page may be a new one with the same button.
        const formState = await readSubmitControl(target);
        await target.click({ timeout: 5000 });
        await page.waitForTimeout(timings.afterClickMs);
        screenshot = await ctx.takeScreenshot(page, `click_${String(description ?? ref).slice(0, 20)}`);
        resultText = `Clicked: ${description ?? ref}${browserBlockedHint(formState, offersNoValidateSubmit(ctx))}`;
        break;
      }
      case NO_VALIDATE_SUBMIT_TOOL: {
        const { description, ref } = input as { description?: string; ref?: string };
        if (!clickToolHasTarget({ description, ref })) {
          resultText = `${NO_VALIDATE_SUBMIT_TOOL}: missing description or ref`;
          break;
        }
        const name = String(description ?? ref);
        if (!offersNoValidateSubmit(ctx)) {
          resultText = ctx.mode === "read-only"
            ? "[Safety Mode: READ-ONLY] Forms are not submitted in this mode."
            : `${NO_VALIDATE_SUBMIT_TOOL} is not available to you. Use click.`;
          break;
        }
        const guard = await guardSafeBrowserClick(page, description ?? "", ctx.mode, ref);
        if (!guard.allowed) {
          log.info(`  [guardrails] blocked submit: ${name}`);
          screenshot = await ctx.takeScreenshot(page, `blocked_submit_${name.slice(0, 20)}`);
          resultText = guard.message;
          break;
        }
        const target = await resolveClickLocatorOrThrow(page, { description, ref });
        const formState = await readSubmitControl(target);
        if (!formState?.submitsForm) {
          resultText = `"${name}" is not a submit button of a form, so the browser has no form checks to skip. Use click for it.`;
          break;
        }
        const urlBefore = page.url();
        await saveSnapshotBeforeAction(page, observation);
        await clickWithoutBrowserValidation(target);
        await page.waitForTimeout(timings.afterClickMs);
        screenshot = await ctx.takeScreenshot(page, `novalidate_${name.slice(0, 20)}`);
        resultText = formatNoValidateSubmitResult(formState, name, urlBefore, page.url());
        log.info(`  [form] submitted without the browser's checks: ${name} (${formState.invalid.length} field(s) the browser rejects)`);
        break;
      }
      case "fill": {
        const { label, ref, value } = input as { label?: string; ref?: string; value: string };
        const target = { label, ref };
        if (!fieldTargetHasTarget(target)) {
          resultText = "fill: missing label or ref";
          break;
        }
        const hint = fieldTargetHint(target);
        await saveSnapshotBeforeAction(page, observation);
        let filled = false;
        let passwordField = isPasswordLabel(label ?? "");
        for (const el of fieldCandidates(page, target, "text")) {
          try {
            await el.fill(value, { timeout: 5000 });
            filled = true;
            const typeAttr = await el.getAttribute("type").catch(() => null);
            if (typeAttr === "password") passwordField = true;
            break;
          } catch { /* try next */ }
        }
        if (!filled) throw new Error(`No input field matching: ${hint}`);
        if (passwordField) registerSecret(value);
        await page.waitForTimeout(timings.afterInputMs);
        screenshot = await ctx.takeScreenshot(page, `fill_${hint.slice(0, 20)}`);
        resultText = redactFillResultText(hint, value, passwordField);
        if (passwordField) input.value = REDACTED_SECRET;
        break;
      }
      case "select": {
        const { label, ref, value } = input as { label?: string; ref?: string; value: string };
        const target = { label, ref };
        if (!fieldTargetHasTarget(target)) {
          resultText = "select: missing label or ref";
          break;
        }
        const hint = fieldTargetHint(target);
        await saveSnapshotBeforeAction(page, observation);
        await selectDescribedOption(page, { ...target, value });
        await page.waitForTimeout(timings.afterInputMs);
        screenshot = await ctx.takeScreenshot(page, `select_${hint.slice(0, 20)}`);
        resultText = `Selected "${value}" in "${hint}"`;
        break;
      }
      case "diff_since_last_action": {
        resultText = wrapUntrusted("page diff", await getDiffFromSnapshot(page, observation));
        break;
      }
      case "read_page_text": {
        resultText = wrapUntrusted("page text", await readPageText(page, readLimits.pageTextChars));
        break;
      }
      case "read_accessibility_tree": {
        resultText = wrapUntrusted("accessibility tree", await readAccessibilityTree(page, readLimits.treeChars, readLimits.treeDepth));
        break;
      }
      case "read_console_logs": {
        const logs = getRecentConsoleLogs(observation);
        resultText = logs.length > 0
          ? wrapUntrusted("console logs", JSON.stringify(logs))
          : "(no console logs)";
        break;
      }
      case "read_network_errors": {
        const errors = getRecentNetworkErrors(observation);
        resultText = errors.length > 0
          ? wrapUntrusted("network errors", JSON.stringify(errors))
          : "(no network errors)";
        break;
      }
      case "post_outcome": {
        const { achieved, reason } = input as { achieved: boolean; reason: string };
        if (ctx.scenario) {
          const outcome: ScenarioOutcome = {
            scenarioId: ctx.scenario.id,
            scenarioTitle: ctx.scenario.title,
            agentId,
            agentName: agentLog.agentName,
            achieved: Boolean(achieved),
            reason: String(reason),
            iterations: agentLog.iterations,
          };
          ctx.scenarioOutcomes.push(outcome);
          log.info(`  ${achieved ? "✓" : "✗"} [outcome] "${ctx.scenario.title}": ${achieved ? "achieved" : "NOT achieved"} — ${reason}`);
        }
        resultText = "Outcome recorded.";
        break;
      }
      case "run_a11y_audit": {
        const audit = await runA11yAudit(page);
        // Audit output quotes element markup from the page — untrusted content.
        resultText = wrapUntrusted("a11y audit", formatAuditForAgent(audit));
        log.info(`  [a11y] ${audit.summary}`);
        break;
      }
      case "check_swarm_signals": {
        let currentPath = agentLog.visitedPaths.at(-1) ?? "/";
        try {
          currentPath = new URL(page.url()).pathname || currentPath;
        } catch { /* keep last visited path */ }
        const signals = getSwarmSignals(agentId, 8, currentPath);
        // Signals quote other agents' findings, which quote the app — untrusted.
        resultText = signals.length > 0
          ? `${wrapUntrusted("swarm signals", JSON.stringify({ signals, currentPath }))}\nThese reports are from your current area when possible — try to reproduce them from your own perspective.`
          : `(no reports from other agents in ${currentPath} yet — keep exploring)`;
        break;
      }
      case "post_feedback": {
        const { title, body, category } = input as { title: string; body: string; category: string };
        const rawCategory = String(category);
        const safeCategory = isIssueCategory(rawCategory) ? rawCategory : "ux";
        screenshot = await ctx.takeScreenshot(page, `feedback_${String(title).slice(0, 20)}`);
        const findingId = `${agentId}_${Date.now()}`;
        let findingTracePath: string | undefined;
        if (ctx.traceEnabled) {
          const chunkPath = await saveFindingTraceChunk(page.context(), ctx.runId, findingId);
          findingTracePath = chunkPath ?? traceAgentZipPath(ctx.runId, agentId);
        }
        const finding: Finding = {
          id: findingId,
          runId: ctx.runId,
          agentId,
          agentName: agentLog.agentName,
          role: agentLog.persona,
          title: String(title),
          body: String(body),
          category: safeCategory,
          timestamp: new Date().toISOString(),
          screenshotPath: screenshot.filePath,
          ...(findingTracePath ? { tracePath: findingTracePath } : {}),
          ...(ctx.information === "first-run" ? { information: "first-run" as const } : {}),
        };
        saveFinding(finding);
        agentLog.feedbacksSaved.push({ title: String(title), category: safeCategory, findingId: finding.id });
        log.info(`  → [findings] saved: "${title}" (${safeCategory})`);
        resultText = `Feedback recorded: "${title}" (will become an Issue after triage)`;
        break;
      }
      case "report_regression": {
        const { original_issue_number, original_issue_title, title, body } = input as {
          original_issue_number: string; original_issue_title: string; title: string; body: string;
        };
        const issueId = resolveIssueId(original_issue_number, ctx.closedIssues);
        const safeTitle = neutralizeMentions(String(original_issue_title));
        const safeBody = neutralizeMentions(String(body));
        const url = await ctx.trackers.createIssue(
          `[regression] ${title}`,
          `**Regression:** ${issueId} "${safeTitle}" has reappeared.\n\n${safeBody}\n\n---\n*This issue was auto-generated by an AI regression agent*`,
          ["regression", "feedback-agent"],
        );
        await ctx.trackers.commentOnIssue(
          issueId,
          `⚠️ **Regression detected** by AI agent on ${new Date().toISOString().slice(0, 10)}\n\n${safeBody}${url ? `\n\nNew issue: ${url}` : ""}`,
        );
        agentLog.regressionChecks.push({
          issueNumber: issueId,
          issueTitle: String(original_issue_title),
          status: "regressed",
          note: String(body),
          regressionUrl: url,
        });
        runLog.summary.regressionChecked++;
        runLog.summary.regressionFailed++;
        resultText = JSON.stringify({ reported: true, url });
        break;
      }
      case "mark_verified": {
        const { original_issue_number, original_issue_title, note } = input as {
          original_issue_number: string; original_issue_title: string; note: string;
        };
        const issueId = resolveIssueId(original_issue_number, ctx.closedIssues);
        await ctx.trackers.commentOnIssue(
          issueId,
          `✅ **Verified as fixed** by AI agent on ${new Date().toISOString().slice(0, 10)}\n\n${neutralizeMentions(String(note))}`,
        );
        agentLog.regressionChecks.push({
          issueNumber: issueId,
          issueTitle: String(original_issue_title),
          status: "fixed",
          note: String(note),
          regressionUrl: null,
        });
        runLog.summary.regressionChecked++;
        log.info(`  ✓ verified: ${issueId} "${original_issue_title}"`);
        resultText = JSON.stringify({ verified: true });
        break;
      }
      default: {
        const apiResult = await ctx.executeAppTool(toolName, input, agentId);
        resultText = wrapUntrusted(`api:${toolName}`, JSON.stringify(apiResult));
        break;
      }
    }
  } catch (e) {
    isError = true;
    // Errors thrown by Playwright frequently embed page-authored text verbatim
    // (locator descriptions, strict-mode-violation dumps of matched elements),
    // so this is target-derived content like any other and must go through
    // the same fence as read_page_text / read_accessibility_tree / etc.
    resultText = `error: ${wrapUntrusted("tool error", String(e))}`;
    try {
      screenshot = await ctx.takeScreenshot(page, `error_${toolName}`);
    } catch { /* ignore */ }
  }

  agentLog.actions.push({
    timestamp: new Date().toISOString(),
    tool: toolName,
    input: redactToolInput(toolName, input),
    screenshotPath: screenshot?.filePath ?? null,
    durationMs: Date.now() - startedAt,
  });

  const sendToClaude = isError || TOOLS_THAT_SEND_SCREENSHOT.has(toolName);
  return { text: resultText, screenshot, sendToClaude };
}
