/**
 * shoal-bench judge agreement — how far the judge (bench/judge.ts) and the
 * keyword scorer (bench/score.ts) agree with hand labels.
 *
 * bench/gold/<variant>.json holds findings from real bench runs, each labeled
 * by hand with the seeded bugs it reports (`labels`) and the ones it only
 * touches on (`maybe`, which count either way). This script grades the same
 * findings with the judge and with keywords and compares both to the hand
 * labels. It makes one judge call per gold run and no browser runs.
 *
 * Usage:
 *   npm run bench:agreement                       # both variants
 *   BENCH_VARIANT=forms npm run bench:agreement   # one variant
 *   AGREEMENT_REPEAT=3 npm run bench:agreement    # judge each run 3 times (consistency)
 *   BENCH_JUDGE_MODEL=claude-sonnet-5-5 npm run bench:agreement
 */
import { loadShoalEnv } from "../framework/load-env";
loadShoalEnv({ quiet: process.env.NODE_ENV === "test" });
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { getBudgetState } from "../framework/budget";
import { formatCostUSD } from "../framework/cost";
import { createLLMClient } from "../framework/llm-client";
import * as log from "../framework/log";
import type { Finding } from "../framework/types";
import { judgeFindings, resolveJudgeModel } from "./judge";
import { loadLabels, scoreFindings, type BenchLabel } from "./score";
import { BENCH_VARIANTS, labelsPathForVariant } from "./variants";

const benchDir = path.dirname(fileURLToPath(import.meta.url));

export interface GoldFinding {
  title: string;
  category: Finding["category"];
  body: string;
  /** Seeded bugs this finding reports. */
  labels: string[];
  /** Seeded bugs it touches on without clearly reporting; a scorer may count them or not. */
  maybe: string[];
  why: string;
}

export interface GoldRun {
  runId: string;
  model: string;
  conditions: string;
  findings: GoldFinding[];
}

export interface GoldFile {
  variant: string;
  labeledBy: string;
  runs: GoldRun[];
}

export function loadGold(variantId: string, dir = path.join(benchDir, "gold")): GoldFile {
  return JSON.parse(fs.readFileSync(path.join(dir, `${variantId}.json`), "utf-8")) as GoldFile;
}

/** Gold findings as the Finding objects the scorers take. */
export function goldRunFindings(run: GoldRun): Finding[] {
  return run.findings.map((f, i) => ({
    id: `${run.runId}_gold_${i}`,
    runId: run.runId,
    agentId: "gold",
    agentName: "gold",
    role: "gold",
    title: f.title,
    body: f.body,
    category: f.category,
    timestamp: "1970-01-01T00:00:00.000Z",
  }));
}

/** Which seeded bugs a scorer says each finding reports, by finding index. */
export type Predictions = Set<string>[];

export function keywordPredictions(findings: Finding[], labels: BenchLabel[]): Predictions {
  return findings.map((f) => new Set(scoreFindings([f], labels).detected.map((d) => d.id)));
}

export interface Tally {
  /** Finding × seeded bug pairs, leaving out the ones the gold marks `maybe`. */
  pairs: { tp: number; fp: number; fn: number; tn: number };
  /** Run × seeded bug: was it detected in this run? Labels the gold has only as `maybe` are left out. */
  detection: { agree: number; total: number };
  /** Sum over runs of |scorer's detection rate − gold's|, in percentage points. */
  rateErrorSum: number;
  runs: number;
  disagreements: { runId: string; label: string; gold: boolean; scorer: boolean }[];
  perRun: { runId: string; model: string; gold: number; scorer: number; of: number }[];
}

export function emptyTally(): Tally {
  return {
    pairs: { tp: 0, fp: 0, fn: 0, tn: 0 },
    detection: { agree: 0, total: 0 },
    rateErrorSum: 0,
    runs: 0,
    disagreements: [],
    perRun: [],
  };
}

/** Add one run's comparison to `tally`. */
export function tallyRun(tally: Tally, run: GoldRun, labelIds: string[], predicted: Predictions): Tally {
  const goldDetected = new Set<string>();
  const maybeOnly = new Set<string>();
  const scorerDetected = new Set<string>();

  run.findings.forEach((f, i) => {
    const said = predicted[i] ?? new Set<string>();
    for (const label of labelIds) {
      const gold = f.labels.includes(label);
      const maybe = f.maybe.includes(label);
      const yes = said.has(label);
      if (gold) goldDetected.add(label);
      else if (maybe) maybeOnly.add(label);
      if (yes) scorerDetected.add(label);
      if (maybe && !gold) continue;
      if (gold && yes) tally.pairs.tp += 1;
      else if (gold) tally.pairs.fn += 1;
      else if (yes) tally.pairs.fp += 1;
      else tally.pairs.tn += 1;
    }
  });

  for (const label of labelIds) {
    const gold = goldDetected.has(label);
    if (!gold && maybeOnly.has(label)) continue;
    const scorer = scorerDetected.has(label);
    tally.detection.total += 1;
    if (gold === scorer) tally.detection.agree += 1;
    else tally.disagreements.push({ runId: run.runId, label, gold, scorer });
  }

  const of = labelIds.length;
  tally.rateErrorSum += (Math.abs(scorerDetected.size - goldDetected.size) / of) * 100;
  tally.runs += 1;
  tally.perRun.push({ runId: run.runId, model: run.model, gold: goldDetected.size, scorer: scorerDetected.size, of });
  return tally;
}

function pct(n: number, d: number): string {
  return d === 0 ? "n/a" : `${Math.round((n / d) * 100)}%`;
}

export function summarizeTally(name: string, t: Tally): string[] {
  const { tp, fp, fn } = t.pairs;
  return [
    `${name}: detection decisions agree ${t.detection.agree}/${t.detection.total} (${pct(t.detection.agree, t.detection.total)}), ` +
      `finding labels precision ${pct(tp, tp + fp)} recall ${pct(tp, tp + fn)}, ` +
      `mean detection-rate error ${t.runs ? Math.round(t.rateErrorSum / t.runs) : 0}pt`,
  ];
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function main() {
  const variants = process.env.BENCH_VARIANT ? [process.env.BENCH_VARIANT] : Object.keys(BENCH_VARIANTS);
  const repeat = Math.max(1, parseInt(process.env.AGREEMENT_REPEAT ?? "1", 10) || 1);
  const { client, provider } = createLLMClient();
  const model = resolveJudgeModel();
  const judgeLabel = `${provider}/${model}`;
  const report: Record<string, unknown> = { judge: judgeLabel, repeat, variants: {} };

  for (const variantId of variants) {
    const variant = BENCH_VARIANTS[variantId];
    if (!variant) throw new Error(`Unknown BENCH_VARIANT "${variantId}"`);
    const labels = loadLabels(labelsPathForVariant(variant));
    const labelIds = labels.map((l) => l.id);
    const gold = loadGold(variantId);
    const findingCount = gold.runs.reduce((n, r) => n + r.findings.length, 0);
    log.info(`\n[agreement] ${variantId}: ${gold.runs.length} runs, ${findingCount} findings; judge ${judgeLabel}, ${repeat} pass(es)`);

    const keyword = emptyTally();
    for (const run of gold.runs) tallyRun(keyword, run, labelIds, keywordPredictions(goldRunFindings(run), labels));

    const passes: Tally[] = [];
    const passVerdicts: unknown[] = [];
    for (let p = 0; p < repeat; p++) {
      const judged = await mapLimit(gold.runs, 4, async (run) => {
        const findings = goldRunFindings(run);
        try {
          const result = await judgeFindings(findings, labels, { client, model });
          const byId = new Map(result.verdicts.map((v) => [v.findingId, new Set(v.labels)]));
          return { run, predicted: findings.map((f) => byId.get(f.id) ?? new Set<string>()), verdicts: result.verdicts };
        } catch (e) {
          log.warn(`[agreement] judge failed on ${run.runId}: ${e instanceof Error ? e.message : String(e)}`);
          return { run, predicted: findings.map(() => new Set<string>()), verdicts: [], error: true };
        }
      });
      const tally = emptyTally();
      for (const { run, predicted } of judged) tallyRun(tally, run, labelIds, predicted);
      passes.push(tally);
      passVerdicts.push(judged.map(({ run, verdicts }) => ({ runId: run.runId, verdicts })));
    }

    const lines = [`shoal-bench judge agreement (${variantId})`, "=================================="];
    lines.push("Seeded bugs detected per run:");
    lines.push(`  ${"run".padEnd(20)} ${"model".padEnd(18)} gold  judge${repeat > 1 ? "s" : ""}  keyword`);
    gold.runs.forEach((run, i) => {
      const g = keyword.perRun[i];
      const judges = passes.map((t) => `${t.perRun[i].scorer}`).join(",");
      lines.push(
        `  ${run.runId.padEnd(20)} ${run.model.split("/").pop()!.padEnd(18)} ${`${g.gold}/${g.of}`.padEnd(5)} ${judges.padEnd(6 + repeat)} ${keyword.perRun[i].scorer}/${g.of}`,
      );
    });
    passes.forEach((t, p) => lines.push(...summarizeTally(repeat > 1 ? `judge pass ${p + 1}` : "judge", t)));
    lines.push(...summarizeTally("keyword", keyword));
    for (const [p, t] of passes.entries()) {
      for (const d of t.disagreements) {
        lines.push(`  judge${repeat > 1 ? ` pass ${p + 1}` : ""} ≠ gold: ${d.runId} ${d.label} (gold ${d.gold ? "yes" : "no"}, judge ${d.scorer ? "yes" : "no"})`);
      }
    }
    log.info(`\n${lines.join("\n")}`);
    (report.variants as Record<string, unknown>)[variantId] = { keyword, passes, verdicts: passVerdicts };
  }

  const cost = getBudgetState().sawUnpricedCall ? "unknown (no price for this model)" : `~${formatCostUSD(getBudgetState().spentUSD)}`;
  log.info(`\n[agreement] judge cost: ${cost}`);
  const outDir = path.join(process.cwd(), "logs");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `bench_agreement_${Date.now()}.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf-8");
  log.info(`[agreement] details saved: ${outPath}`);
}

if (process.env.NODE_ENV !== "test") {
  main().catch((e) => {
    log.error(e);
    process.exit(1);
  });
}
