import { describe, it, expect, vi, beforeEach } from "vitest";
import { estimateCost, formatCostUSD } from "../cost";

// OpenRouter のフェッチをモック（ネットワーク不要）
vi.stubGlobal("fetch", vi.fn());

beforeEach(() => {
  vi.mocked(fetch).mockResolvedValue({
    ok: false,
    status: 503,
    json: async () => ({}),
    text: async () => "",
  } as Response);
});

describe("formatCostUSD", () => {
  it("null / undefined は —", () => {
    expect(formatCostUSD(null)).toBe("—");
    expect(formatCostUSD(undefined)).toBe("—");
  });

  it("0 は < $0.0001", () => {
    expect(formatCostUSD(0)).toBe("< $0.0001");
  });

  it("負値は < $0.0001", () => {
    expect(formatCostUSD(-1)).toBe("< $0.0001");
  });

  it("0.0001 ちょうどは 4 桁小数", () => {
    expect(formatCostUSD(0.0001)).toBe("$0.0001");
  });

  it("0.00005 未満は < $0.0001", () => {
    expect(formatCostUSD(0.000005)).toBe("< $0.0001");
  });

  it("0.0001 以上 0.01 未満は 4 桁小数", () => {
    expect(formatCostUSD(0.0023)).toBe("$0.0023");
  });

  it("0.01 以上 1 未満は 3 桁小数", () => {
    expect(formatCostUSD(0.123)).toBe("$0.123");
  });

  it("1 以上は 2 桁小数", () => {
    expect(formatCostUSD(2.5)).toBe("$2.50");
  });
});

describe("estimateCost — free providers", () => {
  it.each(["ollama", "lm-studio", "codex", "claude-cli", "local"])("%s は null を返す", async (provider) => {
    expect(await estimateCost("any-model", provider, 1000, 500)).toBeNull();
  });
});

describe("estimateCost — Anthropic", () => {
  it("claude-haiku-5-5 の料金を計算する（100k トークンまでのリスト価格）", async () => {
    const cost = await estimateCost("claude-haiku-5-5", "anthropic", 1_000_000, 500_000);
    // input: 0.10/1M × 1M = 0.10, output: 0.50/1M × 500k = 0.25 → 0.35
    expect(cost).toBeCloseTo(0.35, 5);
  });

  it("claude-haiku-4-5-20251001 の料金を計算する", async () => {
    const cost = await estimateCost("claude-haiku-4-5-20251001", "anthropic", 1_000_000, 500_000);
    // input: 1/1M × 1M = 1.0, output: 5/1M × 500k = 2.5 → 3.5
    expect(cost).toBeCloseTo(3.5, 5);
  });

  it("prefix match — claude-haiku-4-5-xxx はキーに一致する", async () => {
    const cost = await estimateCost("claude-haiku-4-5-some-suffix", "anthropic", 1_000_000, 0);
    expect(cost).toBeCloseTo(1.0, 5);
  });

  it("不明モデルは null", async () => {
    expect(await estimateCost("claude-unknown-9999", "anthropic", 1000, 500)).toBeNull();
  });

  it("claude-sonnet-4-6 の料金を計算する", async () => {
    const cost = await estimateCost("claude-sonnet-4-6", "anthropic", 1_000_000, 1_000_000);
    // input: 3/1M + output: 15/1M = 18
    expect(cost).toBeCloseTo(18, 5);
  });

  it("claude-opus-4-7 の料金を計算する", async () => {
    const cost = await estimateCost("claude-opus-4-7", "anthropic", 1_000_000, 1_000_000);
    // input: 5/1M + output: 25/1M = 30
    expect(cost).toBeCloseTo(30, 5);
  });

  it("claude-sonnet-5 の料金を計算する", async () => {
    const cost = await estimateCost("claude-sonnet-5", "anthropic", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(12, 5);
  });
});

describe("estimateCost — Bedrock", () => {
  it("anthropic.claude-haiku-5-5 の料金を計算する", async () => {
    const cost = await estimateCost("anthropic.claude-haiku-5-5", "bedrock", 1_000_000, 500_000);
    // global ≤100k: input 0.10 + output 0.25 = 0.35
    expect(cost).toBeCloseTo(0.35, 5);
  });

  it("jp. プレフィックス付き Claude Haiku 5.5 の料金を計算する", async () => {
    const cost = await estimateCost("jp.anthropic.claude-haiku-5-5", "bedrock", 1_000_000, 0);
    expect(cost).toBeCloseTo(0.10, 5);
  });

  it("anthropic.claude-3-5-haiku-20241022-v1:0 の料金を計算する", async () => {
    const cost = await estimateCost("anthropic.claude-3-5-haiku-20241022-v1:0", "bedrock", 1_000_000, 1_000_000);
    // input: 0.8/1M + output: 4/1M = 4.8
    expect(cost).toBeCloseTo(4.8, 5);
  });

  it("クロスリージョンプレフィックス us. を除去してマッチする", async () => {
    const direct = await estimateCost("anthropic.claude-3-5-sonnet-20241022-v2:0", "bedrock", 1_000_000, 0);
    const crossRegion = await estimateCost("us.anthropic.claude-3-5-sonnet-20241022-v2:0", "bedrock", 1_000_000, 0);
    expect(crossRegion).toBeCloseTo(direct!, 8);
  });

  it("apac. プレフィックスを除去してマッチする", async () => {
    const direct = await estimateCost("anthropic.claude-sonnet-4-5-20250929-v1:0", "bedrock", 1_000_000, 0);
    const apac = await estimateCost("apac.anthropic.claude-sonnet-4-5-20250929-v1:0", "bedrock", 1_000_000, 0);
    expect(apac).toBeCloseTo(direct!, 8);
  });

  it("jp. プレフィックス付き Claude 4.5 Sonnet の料金を計算する", async () => {
    const cost = await estimateCost("jp.anthropic.claude-sonnet-4-5-20250929-v1:0", "bedrock", 1_000_000, 1_000_000);
    // input: 3/1M + output: 15/1M = 18
    expect(cost).toBeCloseTo(18, 5);
  });

  it("jp. プレフィックス付き Claude 4.5 Haiku の料金を計算する", async () => {
    const cost = await estimateCost("jp.anthropic.claude-haiku-4-5-20251001-v1:0", "bedrock", 1_000_000, 500_000);
    // global rate: input 1/1M × 1M = 1.0 + output 5/1M × 500k = 2.5 → 3.5
    expect(cost).toBeCloseTo(3.5, 5);
  });

  it("インファレンスプロファイル ID (バージョンサフィックスなし) の料金を計算する", async () => {
    const cost = await estimateCost("jp.anthropic.claude-sonnet-4-6", "bedrock", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(18, 5);
  });

  it("global. プレフィックス付き Claude Opus 4.6 (-v1 サフィックス) の料金を計算する", async () => {
    const cost = await estimateCost("global.anthropic.claude-opus-4-6-v1", "bedrock", 1_000_000, 1_000_000);
    // input: 5/1M + output: 25/1M = 30
    expect(cost).toBeCloseTo(30, 5);
  });

  it("Claude Opus 4.5 の料金を計算する", async () => {
    const cost = await estimateCost("us.anthropic.claude-opus-4-5-20251101-v1:0", "bedrock", 1_000_000, 0);
    expect(cost).toBeCloseTo(5, 5);
  });

  it("Claude Sonnet 4 (20250514) の料金を計算する", async () => {
    const cost = await estimateCost("anthropic.claude-sonnet-4-20250514-v1:0", "bedrock", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(18, 5);
  });

  it("Claude 3.7 Sonnet の料金を計算する", async () => {
    const cost = await estimateCost("anthropic.claude-3-7-sonnet-20250219-v1:0", "bedrock", 1_000_000, 0);
    expect(cost).toBeCloseTo(3, 5);
  });

  it("Claude Sonnet 5 の料金を計算する", async () => {
    const cost = await estimateCost("global.anthropic.claude-sonnet-5-v1", "bedrock", 1_000_000, 1_000_000);
    // input: 2/1M + output: 10/1M = 12
    expect(cost).toBeCloseTo(12, 5);
  });

  it("Claude 3 Sonnet の料金を計算する", async () => {
    const cost = await estimateCost("anthropic.claude-3-sonnet-20240229-v1:0", "bedrock", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(18, 5);
  });

  it("不明モデルは null", async () => {
    expect(await estimateCost("anthropic.claude-unknown-v99:0", "bedrock", 1000, 500)).toBeNull();
  });

  it("短いモデル ID はより長い表のキーを盗まない（opus-4 ≠ opus-4-8）", async () => {
    // 旧実装は `k.startsWith(id)` だったので anthropic.claude-opus-4 が
    // anthropic.claude-opus-4-8-v1（input $5）に先に当たっていた。
    const cost = await estimateCost("anthropic.claude-opus-4", "bedrock", 1_000_000, 0);
    expect(cost).toBeCloseTo(15, 5);
  });
});

describe("estimateCost — OpenAI", () => {
  it("gpt-4o の料金を計算する", async () => {
    const cost = await estimateCost("gpt-4o", "openai", 1_000_000, 1_000_000);
    // input: 5/1M + output: 15/1M = 20
    expect(cost).toBeCloseTo(20, 5);
  });

  it("gpt-4o-mini の料金を計算する", async () => {
    const cost = await estimateCost("gpt-4o-mini", "openai", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(0.75, 5);
  });

  it("不明モデルは null", async () => {
    expect(await estimateCost("gpt-unknown", "openai", 1000, 500)).toBeNull();
  });

  it("最長一致 — gpt-4o-mini-2024-07-18 は gpt-4o ではなく gpt-4o-mini の料金になる", async () => {
    // gpt-4o-mini-2024-07-18 は "gpt-4o" にも "gpt-4o-mini" にも前方一致するが、
    // より長く一致する gpt-4o-mini（安い方）が優先されるべき
    const cost = await estimateCost("gpt-4o-mini-2024-07-18", "openai", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(0.75, 5); // gpt-4o-mini の料金（gpt-4o の 20 ではない）
  });

  it("o1-mini-2024-09-12 は o1 ではなく o1-mini の料金になる", async () => {
    const cost = await estimateCost("o1-mini-2024-09-12", "openai", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(15, 5); // o1-mini: 3 + 12 = 15（o1 の 75 ではない）
  });
});

describe("estimateCost — OpenRouter", () => {
  it("fetch 失敗時は null を返す", async () => {
    expect(await estimateCost("some/model", "openrouter", 1000, 500)).toBeNull();
  });

  it("fetch 成功時はレスポンスの料金を使う", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{ id: "some/model", pricing: { prompt: "0.000003", completion: "0.000015" } }],
      }),
    } as Response);
    const cost = await estimateCost("some/model", "openrouter", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(18, 5);
  });

  it("TTL 以内の再呼び出しはキャッシュを使い fetch を呼ばない", async () => {
    // 直前のテストで openrouterCache が温まっている前提（モジュールレベルで共有）
    vi.mocked(fetch).mockClear();
    const cost = await estimateCost("some/model", "openrouter", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(18, 5);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("pricing フィールドが無いモデルは 0/0 として扱われる", async () => {
    vi.useFakeTimers();
    vi.advanceTimersByTime(60 * 60 * 1000 + 1000); // キャッシュ TTL を超過させて再 fetch させる
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: [{ id: "no-pricing/model" }] }),
    } as Response);
    const cost = await estimateCost("no-pricing/model", "openrouter", 1000, 500);
    expect(cost).toBe(0);
    vi.useRealTimers();
  });

  it("pricing.prompt が数値に変換できない場合はそのモデルを map に含めず null を返す", async () => {
    vi.useFakeTimers();
    vi.advanceTimersByTime(60 * 60 * 1000 + 1000);
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{ id: "invalid-pricing/model", pricing: { prompt: "not-a-number", completion: "0.001" } }],
      }),
    } as Response);
    const cost = await estimateCost("invalid-pricing/model", "openrouter", 1000, 500);
    expect(cost).toBeNull();
    vi.useRealTimers();
  });
});
