import { describe, it, expect } from "vitest";
import {
  MAX_BENCH_RUNS,
  formatRepeatSummary,
  resolveBenchRuns,
  scoreEntryFromRepeats,
  summarizeRepeats,
  type RunScore,
} from "../repeat";
import { formatPublishedScoresMarkdown, type BenchLabel, type BenchResult } from "../score";

const labels: BenchLabel[] = [
  { id: "a", description: "A", keywords: ["a"] },
  { id: "b", description: "B", keywords: ["b"] },
];

function result(detected: string[], totalFindings: number, unmatched: number): BenchResult {
  return {
    detected: detected.map((id) => ({ id, matchedBy: [`finding for ${id}`] })),
    missed: labels.filter((l) => !detected.includes(l.id)),
    detectionRate: detected.length / labels.length,
    totalFindings,
    unmatchedFindings: unmatched,
    precision: totalFindings > 0 ? (totalFindings - unmatched) / totalFindings : null,
  };
}

function run(id: string, detected: string[], keyword: string[], findings = 4, unmatched = 2, scorer = "judge:anthropic/claude-haiku-5-5"): RunScore {
  return { runId: id, scorer, result: result(detected, findings, unmatched), keyword: result(keyword, findings, 0) };
}

describe("resolveBenchRuns", () => {
  it("既定は 1 回、BENCH_RUNS で回数を指定できる", () => {
    expect(resolveBenchRuns({})).toBe(1);
    expect(resolveBenchRuns({ BENCH_RUNS: "5" })).toBe(5);
  });

  it("整数でない値や上限を超える値は止める（有料の run を誤って大量に始めない）", () => {
    expect(() => resolveBenchRuns({ BENCH_RUNS: "0" })).toThrow(/whole number/);
    expect(() => resolveBenchRuns({ BENCH_RUNS: "2.5" })).toThrow(/whole number/);
    expect(() => resolveBenchRuns({ BENCH_RUNS: "five" })).toThrow(/whole number/);
    expect(() => resolveBenchRuns({ BENCH_RUNS: String(MAX_BENCH_RUNS + 1) })).toThrow(/capped/);
  });
});

describe("summarizeRepeats", () => {
  const runs = [run("r1", ["a"], ["a", "b"]), run("r2", ["a", "b"], ["a", "b"]), run("r3", [], ["b"], 0, 0)];

  it("平均・範囲・バグごとの検出回数を出す", () => {
    const s = summarizeRepeats(runs, labels);
    expect(s.runs).toBe(3);
    expect(s.meanDetection).toBeCloseTo(0.5);
    expect([s.minDetection, s.maxDetection]).toEqual([0, 1]);
    expect(s.perLabel).toEqual([{ id: "a", detectedIn: 2 }, { id: "b", detectedIn: 1 }]);
    expect(s.meanKeywordDetection).toBeCloseTo(5 / 6);
  });

  it("精度は finding のあった run だけで平均する", () => {
    expect(summarizeRepeats(runs, labels).meanPrecision).toBeCloseTo(0.5);
    expect(summarizeRepeats([run("r", [], [], 0, 0)], labels).meanPrecision).toBeNull();
  });

  it("採点方式が run ごとに違えば、それぞれの回数を残す", () => {
    const s = summarizeRepeats([run("r1", ["a"], ["a"]), run("r2", ["a"], ["a"], 4, 2, "keyword")], labels);
    expect(s.scorers).toEqual([{ scorer: "judge:anthropic/claude-haiku-5-5", runs: 1 }, { scorer: "keyword", runs: 1 }]);
    expect(formatRepeatSummary(s, [], "store")).toContain("Scorers differed between runs");
  });

  it("run が 0 件なら例外", () => {
    expect(() => summarizeRepeats([], labels)).toThrow();
  });
});

describe("formatRepeatSummary", () => {
  it("run ごとの点と、バグごとに何回見つかったかを出す", () => {
    const runs = [run("r1", ["a"], ["a", "b"]), run("r2", ["a", "b"], ["a", "b"])];
    const text = formatRepeatSummary(summarizeRepeats(runs, labels), runs, "store");
    expect(text).toContain("shoal-bench summary (store, 2 runs)");
    expect(text).toContain("run 1: 1/2 (50%)  keyword 2/2  findings 4  r1");
    expect(text).toContain("Detection: mean 75%, range 50%–100%");
    expect(text).toContain("  a: 2/2");
    expect(text).toContain("  b: 1/2");
  });
});

describe("scoreEntryFromRepeats", () => {
  it("1 件のエントリにまとめ、公開表では範囲と回数を添える", () => {
    const runs = [run("r1", ["a"], ["a", "b"]), run("r2", ["a", "b"], ["a", "b"], 5, 1)];
    const entry = scoreEntryFromRepeats(summarizeRepeats(runs, labels), {
      variant: "store",
      model: "anthropic/claude-haiku-5-5",
      runDate: "2026-12-07",
      config: "MAX_BROWSERS=3, SHOAL_MODE=full",
    });
    expect(entry).toMatchObject({
      detectionRate: 75,
      detectionRange: [50, 100],
      runs: 2,
      totalFindings: 5, // 4.5 rounded
      unmatchedFindings: 2, // 1.5 rounded
      scorer: "judge:anthropic/claude-haiku-5-5",
      keywordDetectionRate: 100,
    });
    expect(entry.precision).toBeCloseTo(0.65);
    const md = formatPublishedScoresMarkdown({ updatedAt: "2026-12-07", entries: [entry] });
    expect(md).toContain("| store | anthropic/claude-haiku-5-5 | judge (anthropic/claude-haiku-5-5) | 75% (50–100%, 2 runs) | 65% | 5 | 2 | 2026-12-07 |");
  });
});
