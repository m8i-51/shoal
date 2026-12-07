import type { LLMClient } from "./llm-client";
import { completeText } from "./tool-session";
import type { ProductSpec } from "./product-discovery";
import {
  BOUNDARY_PUSHING_CONTRACT,
  BOUNDARY_PUSHING_SEED,
  formatPersonaContract,
} from "./persona-contract";
import * as log from "./log";

/** Appended to every org-design result so the roster always hears this person. */
export function boundaryPushingRosterNote(): string {
  return `[Boundary-pushing persona]
Always keep one roster member with seed "${BOUNDARY_PUSHING_SEED}".
Use this contract as written. Do not rewrite Exploration into steps for this app, and do not turn discovery's threshold candidates into instructions. Only an area hint, applied at run time, says where they look first.
${formatPersonaContract(BOUNDARY_PUSHING_CONTRACT, "informed")}`;
}

export interface OrgDesign {
  personaGuidance: string;
}

// Evaluation lenses always included regardless of app type / アプリ種別に関わらず常に含める観点
export const UNIVERSAL_LENSES = [
  "Accessibility: keyboard navigation, screen reader compatibility, error message clarity, non-color-dependent information, sufficient contrast, focus indicators — browser agents should call the run_a11y_audit tool for measured WCAG evidence / アクセシビリティ観点",
  "Security: missing auth checks, input validation gaps, excessive error detail exposure, CSRF exposure, sensitive data in URLs / セキュリティ観点",
  "Business logic: calculation accuracy, status transitions, approval flow correctness, edge case handling in forms / ビジネスロジック観点",
  "Data integrity: UI reflects actual state after actions, silent save failures, optimistic update inconsistencies / データ整合性観点",
  "New user: first-time usability, onboarding clarity, instruction completeness, error recovery, empty state messaging / 新規ユーザー観点",
  "UX design: interaction feedback (loading states, success/error messages), form usability, modal and dialog behavior, navigation consistency, micro-interactions — evaluate against established HCI principles: Fitts's Law (are touch/click targets large and close enough?), Hick's Law (are choices overwhelming?), Miller's Law (is the amount of information shown at once within cognitive limits?), Jakob's Law (does the app behave like similar apps users already know?), Nielsen's heuristics (visibility of system status, error prevention, recognition over recall) / UXデザイン観点",
  "Visual design: spacing and alignment consistency, typography hierarchy, color usage and contrast, component coherence across screens, mobile responsiveness — flag anything that looks broken, cramped, or visually inconsistent / ビジュアルデザイン観点",
  "Product/PM: feature discoverability, user journey clarity, obvious next actions, drop-off risk points, call-to-action prominence, whether the app communicates its value clearly, missing features that users of this type would expect / プロダクト・PM観点",
  "Power user: keyboard shortcuts availability, bulk operations, filtering/sorting depth, export options, API access, customization options / パワーユーザー観点",
  "Mobile/touch: touch target sizes, gesture support, viewport adaptation, thumb-reachable key actions / モバイル・タッチ観点",
];

export async function designOrg(spec: ProductSpec, client: LLMClient, model: string, coverageSummary?: string): Promise<OrgDesign> {
  log.info("\n[persona-policy] starting...");

  const text = await completeText({
    provider: process.env.LLM_PROVIDER ?? "anthropic",
    client,
    model,
    // The answer itself is long (classification, user types, 5–8 recruits
    // with behavioral contracts, instructions), so 1024 cut it short on every
    // bench run even with the thinking headroom added on top. The cap only
    // bounds the response; unused tokens cost nothing.
    maxTokens: 8192,
    system: `You are a software QA expert.
Given an app specification, infer the organization and user base,
then define an agent recruitment policy for testing.`,
    userPrompt: `Design a test agent recruitment policy for the following app.

[App Overview]
${spec.appDescription}

[Target Users]
${spec.targetUsers}

[Implemented Features]
${spec.features}
${spec.designContext ? `\n[Design Context]\n${spec.designContext}\n` : ""}${coverageSummary ? `\n[Coverage History]\n${coverageSummary}\nUse this to identify underrepresented perspectives and adjust the recruitment policy accordingly.\n` : ""}
Please output the following:

## App type classification
Classify this app as one of:
- "business": used in work contexts by employees with specific job roles (CRM, project management, HR tools, etc.)
- "consumer": used by individuals in personal contexts (personal finance, entertainment, health, productivity, etc.)
- "mixed": significant use in both contexts

## User types for this app
(What kinds of users exist — described appropriately for the app type)

## Agent types to recruit (5–8 types)

**If business app:**
Recruit primarily by job role and function (e.g., sales rep, manager, admin).
Include personas with varying technical literacy within those roles.

**If consumer app:**
Recruit primarily as real end-users — define by lifestyle, demographics, and usage context.
Focus on who actually uses this app in daily life, not job titles.
Examples for a subscription tracker: "budget-conscious student juggling streaming costs", "freelancer tracking SaaS tool expenses", "household manager reviewing family subscriptions".
Avoid professional/specialist titles (QA engineer, PM, auditor) as primary personas — these are not real users of this app.

**If mixed:**
Balance job-role personas and lifestyle-based end-user personas.

**Behavioral contracts (required):**
A persona is not a bio. Recruits must differ in observable behavior on the SAME screen — a 4-step first-run tutorial should fork. One person mashes Next and closes it unread (speed, selective attention). Another reads every step (cautious, confirms before proceeding). Write that as Behavioral Rules (Discovery / Comprehension / Help-seeking / Exploration), a Knowledge Boundary (what they do not know — do not give them the feature list just because the model has it), confusion state-update rules, and abandonment thresholds.
Set information to first-run for at least one new-user recruit if the roster has none — that person gets no spec and no diagnostic tools. Never first-run on accessibility or security specialists.
Do not recruit two people who would both read the tutorial carefully. Check existing agents' traits and fill the missing fork.

**Always include as supplement (1–2 personas regardless of app type):**
- 1 UX evaluator: focuses on visual consistency, interaction patterns, HIG/Material compliance
- 1 edge-case/accessibility evaluator: focuses on error handling, accessibility, stress scenarios
- 1 boundary-pushing person (required). Seed: "${BOUNDARY_PUSHING_SEED}". Copy this exploration rule verbatim — it is how they use any app, not a checklist of this product's fields: "When an input suggests a limit, try that limit once."

## Recruitment instructions for the persona designer agent
(Concrete guidelines based on the above — emphasize that the majority of personas should reflect real users of this specific app, with expert evaluators as a minority supplement)`,
  });

  const personaGuidance = `${text}

[Universal Evaluation Lenses]
Include one of the following perspectives in each agent's persona to ensure diverse findings:
${UNIVERSAL_LENSES.map((l) => `- ${l}`).join("\n")}

[Design Standards Reference]
When recruiting UX/design-oriented agents, give them awareness of these standards:
- Apple HIG: clear visual hierarchy, immediate feedback, forgiveness (undo/cancel), consistent navigation, minimal cognitive load
- Material Design: meaningful motion, bold clear typography, responsive layout, accessible color contrast (WCAG AA minimum)
- General web conventions: F-pattern reading, above-the-fold CTAs, error prevention over error recovery, progressive disclosure for complex forms
- HCI principles to apply when exploring:
  - Fitts's Law: notice when important buttons are small, far from natural cursor/thumb position, or hard to tap on mobile
  - Hick's Law: flag screens with too many choices that slow down decision-making
  - Miller's Law: flag when more than ~7 items are shown without grouping or progressive disclosure
  - Jakob's Law: flag interactions that contradict conventions users expect from similar apps (e.g., swipe to delete, pull to refresh, hamburger menus)
  - Nielsen's heuristics: check for missing system status feedback, unclear error messages, lack of undo, and forcing users to recall rather than recognize

${boundaryPushingRosterNote()}`;

  log.info("[persona-policy] done");
  return { personaGuidance };
}
