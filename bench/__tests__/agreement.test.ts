import { describe, it, expect } from "vitest";
import {
  emptyTally,
  goldRunFindings,
  keywordPredictions,
  loadGold,
  summarizeTally,
  tallyRun,
  type GoldRun,
} from "../agreement";
import { loadLabels, type BenchLabel } from "../score";
import { BENCH_VARIANTS, labelsPathForVariant } from "../variants";

const labels: BenchLabel[] = [
  { id: "cart-total-wrong", description: "total ignores quantity", keywords: ["total"] },
  { id: "low-contrast", description: "buy button text nearly invisible", keywords: ["contrast"] },
];
const ids = labels.map((l) => l.id);

function run(findings: GoldRun["findings"]): GoldRun {
  return { runId: "run_1", model: "anthropic/claude-haiku-5-5", conditions: "test", findings };
}

function finding(labels: string[], maybe: string[] = [], title = "t"): GoldRun["findings"][number] {
  return { title, category: "bug", body: "", labels, maybe, why: "" };
}

describe("tallyRun", () => {
  it("finding × ラベルの一致を数え、maybe の組は数えない", () => {
    const gold = run([finding(["cart-total-wrong"]), finding([], ["low-contrast"]), finding([])]);
    const t = tallyRun(emptyTally(), gold, ids, [
      new Set(["cart-total-wrong"]),
      new Set(["low-contrast"]), // maybe: either answer is fine
      new Set(["cart-total-wrong"]), // wrong
    ]);
    expect(t.pairs).toEqual({ tp: 1, fp: 1, fn: 0, tn: 3 });
  });

  it("run ごとの検出の一致を数え、maybe だけのラベルは除き、食い違いを記録する", () => {
    const gold = run([finding(["cart-total-wrong"]), finding([], ["low-contrast"])]);
    const t = tallyRun(emptyTally(), gold, ids, [new Set(), new Set(["low-contrast"])]);
    expect(t.detection).toEqual({ agree: 0, total: 1 });
    expect(t.disagreements).toEqual([{ runId: "run_1", label: "cart-total-wrong", gold: true, scorer: false }]);
    expect(t.perRun).toEqual([{ runId: "run_1", model: "anthropic/claude-haiku-5-5", gold: 1, scorer: 1, of: 2 }]);
  });

  it("検出率の誤差を run ごとに足す（パーセントポイント）", () => {
    const t = emptyTally();
    tallyRun(t, run([finding(["cart-total-wrong"])]), ids, [new Set(["cart-total-wrong", "low-contrast"])]);
    tallyRun(t, run([finding([])]), ids, [new Set()]);
    expect(t.rateErrorSum).toBe(50);
    expect(summarizeTally("judge", t)[0]).toContain("mean detection-rate error 25pt");
  });
});

describe("keywordPredictions", () => {
  it("finding ごとにキーワードの一致したラベルを返す", () => {
    const gold = run([finding([], [], "Total looks off"), finding([], [], "Nice layout")]);
    const predicted = keywordPredictions(goldRunFindings(gold), labels);
    expect(predicted.map((s) => [...s])).toEqual([["cart-total-wrong"], []]);
  });
});

describe("bench/gold", () => {
  for (const variant of Object.values(BENCH_VARIANTS)) {
    it(`${variant.id}: 正解データのラベルはすべてそのバリアントのラベルにあり、各 finding に理由がある`, () => {
      const known = new Set(loadLabels(labelsPathForVariant(variant)).map((l) => l.id));
      const gold = loadGold(variant.id);
      expect(gold.variant).toBe(variant.id);
      expect(gold.runs.length).toBeGreaterThan(0);
      for (const r of gold.runs) {
        for (const f of r.findings) {
          for (const l of [...f.labels, ...f.maybe]) expect(known.has(l), `${r.runId}: ${l}`).toBe(true);
          expect(f.labels.filter((l) => f.maybe.includes(l))).toEqual([]);
          expect(f.why.length).toBeGreaterThan(0);
          expect(f.title.length).toBeGreaterThan(0);
        }
      }
    });
  }
});
