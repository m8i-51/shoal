/**
 * Several bench runs of one variant, summarized.
 *
 * Agents explore non-deterministically: in 17 Haiku runs the same variant
 * scored anywhere from 1/7 to 4/7. One run says little, so `BENCH_RUNS=N`
 * runs the variant N times and reports the mean, the range, and how often
 * each seeded bug was found. Each run gets a fresh copy of the seeded app.
 * With `BENCH_WORKDIR` the runs share one working directory, so the per-run
 * lines show what carrying agents and coverage over does.
 */
import type { BenchLabel, BenchResult, BenchScoreEntry } from "./score";

/** Upper bound on `BENCH_RUNS`, so a typo cannot start a hundred paid runs. */
export const MAX_BENCH_RUNS = 20;

export function resolveBenchRuns(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.BENCH_RUNS?.trim();
  if (!raw) return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`BENCH_RUNS must be a whole number from 1 to ${MAX_BENCH_RUNS}, got "${raw}"`);
  if (n > MAX_BENCH_RUNS) throw new Error(`BENCH_RUNS is capped at ${MAX_BENCH_RUNS}, got ${n}`);
  return n;
}

export interface RunScore {
  runId: string;
  /** `judge:<provider>/<model>` or `keyword`. */
  scorer: string;
  result: BenchResult;
  keyword: BenchResult;
}

export interface RepeatSummary {
  runs: number;
  /** 0..1 */
  meanDetection: number;
  minDetection: number;
  maxDetection: number;
  /** Mean over runs that had findings; null when none did. */
  meanPrecision: number | null;
  meanFindings: number;
  meanUnmatched: number;
  meanKeywordDetection: number;
  /** How many runs found each seeded bug, in label order. */
  perLabel: { id: string; detectedIn: number }[];
  /** Each distinct scorer and how many runs it scored. */
  scorers: { scorer: string; runs: number }[];
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

export function summarizeRepeats(runs: RunScore[], labels: BenchLabel[]): RepeatSummary {
  if (runs.length === 0) throw new Error("summarizeRepeats needs at least one run");
  const rates = runs.map((r) => r.result.detectionRate);
  const precisions = runs.map((r) => r.result.precision).filter((p): p is number => p !== null);
  const scorerCounts = new Map<string, number>();
  for (const r of runs) scorerCounts.set(r.scorer, (scorerCounts.get(r.scorer) ?? 0) + 1);
  return {
    runs: runs.length,
    meanDetection: mean(rates),
    minDetection: Math.min(...rates),
    maxDetection: Math.max(...rates),
    meanPrecision: precisions.length > 0 ? mean(precisions) : null,
    meanFindings: mean(runs.map((r) => r.result.totalFindings)),
    meanUnmatched: mean(runs.map((r) => r.result.unmatchedFindings)),
    meanKeywordDetection: mean(runs.map((r) => r.keyword.detectionRate)),
    perLabel: labels.map((l) => ({
      id: l.id,
      detectedIn: runs.filter((r) => r.result.detected.some((d) => d.id === l.id)).length,
    })),
    scorers: [...scorerCounts].map(([scorer, n]) => ({ scorer, runs: n })),
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

export function formatRepeatSummary(summary: RepeatSummary, runs: RunScore[], variantId: string): string {
  const total = summary.perLabel.length;
  const lines = [
    `shoal-bench summary (${variantId}, ${summary.runs} runs)`,
    "==================",
    ...runs.map(
      (r, i) =>
        `  run ${i + 1}: ${r.result.detected.length}/${total} (${pct(r.result.detectionRate)})` +
        `  keyword ${r.keyword.detected.length}/${total}  findings ${r.result.totalFindings}  ${r.runId}`,
    ),
    `Detection: mean ${pct(summary.meanDetection)}, range ${pct(summary.minDetection)}–${pct(summary.maxDetection)}`,
    `Precision: ${summary.meanPrecision === null ? "n/a" : `mean ${pct(summary.meanPrecision)}`}; findings per run ${summary.meanFindings.toFixed(1)}`,
    `Keyword scorer, for comparison: mean ${pct(summary.meanKeywordDetection)}`,
    "Found in how many runs:",
    ...summary.perLabel.map((l) => `  ${l.id}: ${l.detectedIn}/${summary.runs}`),
  ];
  if (summary.scorers.length > 1) {
    lines.push(`Scorers differed between runs: ${summary.scorers.map((s) => `${s.scorer} ×${s.runs}`).join(", ")}`);
  }
  return lines.join("\n");
}

/** One `bench/scores.json` entry for the whole set of runs. */
export function scoreEntryFromRepeats(
  summary: RepeatSummary,
  base: Pick<BenchScoreEntry, "variant" | "model" | "runDate" | "config">,
): BenchScoreEntry {
  return {
    ...base,
    detectionRate: Math.round(summary.meanDetection * 100),
    detectionRange: [Math.round(summary.minDetection * 100), Math.round(summary.maxDetection * 100)],
    runs: summary.runs,
    totalFindings: Math.round(summary.meanFindings),
    unmatchedFindings: Math.round(summary.meanUnmatched),
    precision: summary.meanPrecision,
    scorer: summary.scorers.map((s) => (summary.scorers.length > 1 ? `${s.scorer} ×${s.runs}` : s.scorer)).join(", "),
    keywordDetectionRate: Math.round(summary.meanKeywordDetection * 100),
  };
}
