// Per-token USD prices (as of 2026-04)
import * as log from "./log";
import { FREE_PROVIDER_IDS } from "./providers";
const ANTHROPIC_PRICING: Record<string, { input: number; output: number }> = {
  // Claude 5.x
  "claude-fable-5":             { input: 10 / 1e6,  output: 50 / 1e6  },
  "claude-mythos-5":            { input: 10 / 1e6,  output: 50 / 1e6  },
  "claude-opus-5":              { input: 5 / 1e6,   output: 25 / 1e6  },
  "claude-sonnet-5":            { input: 2 / 1e6,   output: 10 / 1e6  },
  // Claude 4.x Opus
  "claude-opus-4-8":            { input: 5 / 1e6,   output: 25 / 1e6  },
  "claude-opus-4-7":            { input: 5 / 1e6,   output: 25 / 1e6  },
  "claude-opus-4-6":            { input: 5 / 1e6,   output: 25 / 1e6  },
  "claude-opus-4-5":            { input: 5 / 1e6,   output: 25 / 1e6  },
  "claude-opus-4-1":            { input: 15 / 1e6,  output: 75 / 1e6  },
  "claude-opus-4":              { input: 15 / 1e6,  output: 75 / 1e6  },
  // Claude 4.x Sonnet
  "claude-sonnet-4-6":          { input: 3 / 1e6,   output: 15 / 1e6  },
  "claude-sonnet-4-5":          { input: 3 / 1e6,   output: 15 / 1e6  },
  "claude-sonnet-4":            { input: 3 / 1e6,   output: 15 / 1e6  },
  // Claude Haiku 5.5. Anthropic list price for prompts up to 100,000 tokens
  // (pricing page, checked 2026-11-11): $0.10 / $0.50 per MTok. Prompts over
  // 100,000 tokens are $0.50 / $2.50. This table has no prompt-length tier,
  // so the spend cap uses the up-to-100k rate.
  "claude-haiku-5-5":           { input: 0.10 / 1e6, output: 0.50 / 1e6 },
  // Claude Haiku 4.5. Anthropic list price $1 / $5 per MTok (pricing page,
  // checked 2026-12-07). $0.80 / $4 is Haiku 3.5's price, not this model's.
  "claude-haiku-4-5-20251001":  { input: 1 / 1e6,   output: 5 / 1e6   },
  "claude-haiku-4-5":           { input: 1 / 1e6,   output: 5 / 1e6   },
  // Claude 3.7
  "claude-3-7-sonnet-20250219": { input: 3 / 1e6,   output: 15 / 1e6  },
  "claude-3-7-sonnet":          { input: 3 / 1e6,   output: 15 / 1e6  },
  // Claude 3.5
  "claude-3-5-sonnet-20241022": { input: 3 / 1e6,   output: 15 / 1e6  },
  "claude-3-5-sonnet-20240620": { input: 3 / 1e6,   output: 15 / 1e6  },
  "claude-3-5-haiku-20241022":  { input: 0.8 / 1e6, output: 4 / 1e6   },
  // Claude 3
  "claude-3-opus-20240229":     { input: 15 / 1e6,  output: 75 / 1e6  },
  "claude-3-sonnet-20240229":   { input: 3 / 1e6,   output: 15 / 1e6  },
  "claude-3-haiku-20240307":    { input: 0.25 / 1e6, output: 1.25 / 1e6 },
};

// Bedrock on-demand pricing (us-east-1, as of 2026-04)
const BEDROCK_PRICING: Record<string, { input: number; output: number }> = {
  // Claude 5.x
  "anthropic.claude-opus-5-v1":                { input: 5 / 1e6,   output: 25 / 1e6  },
  "anthropic.claude-sonnet-5-v1":              { input: 2 / 1e6,   output: 10 / 1e6  },
  "anthropic.claude-fable-5-v1":               { input: 10 / 1e6,  output: 50 / 1e6  },
  // Claude 4.x Opus
  "anthropic.claude-opus-4-8-v1":              { input: 5 / 1e6,   output: 25 / 1e6  },
  "anthropic.claude-opus-4-7-v1:0":            { input: 5 / 1e6,   output: 25 / 1e6  },
  "anthropic.claude-opus-4-6-v1":              { input: 5 / 1e6,   output: 25 / 1e6  },
  "anthropic.claude-opus-4-5-20251101-v1:0":   { input: 5 / 1e6,   output: 25 / 1e6  },
  "anthropic.claude-opus-4-1-20250805-v1:0":   { input: 15 / 1e6,  output: 75 / 1e6  },
  "anthropic.claude-opus-4-20250514-v1:0":     { input: 15 / 1e6,  output: 75 / 1e6  },
  // Claude 4.x Sonnet
  "anthropic.claude-sonnet-4-6":               { input: 3 / 1e6,   output: 15 / 1e6  },
  "anthropic.claude-sonnet-4-6-v1:0":          { input: 3 / 1e6,   output: 15 / 1e6  },
  "anthropic.claude-sonnet-4-5-20250929-v1:0": { input: 3 / 1e6,   output: 15 / 1e6  },
  "anthropic.claude-sonnet-4-20250514-v1:0":   { input: 3 / 1e6,   output: 15 / 1e6  },
  // Claude Haiku 5.5. Global ≤100k list price matches the Claude API
  // ($0.10 / $0.50 per MTok; Anthropic rate card, 2026-10-07). In-region and
  // geo are $0.11 / $0.55, and prompts over 100k tokens are 5× either rate.
  // Flat entry, same as the other Claude 5 rows: the global ≤100k rate.
  "anthropic.claude-haiku-5-5":                { input: 0.10 / 1e6, output: 0.50 / 1e6 },
  // Claude Haiku 4.5. Global endpoint $1 / $5 per MTok, same as the Claude
  // API. Regional prefixes (us./eu./jp./apac./au.) carry a 10% premium,
  // $1.10 / $5.50 (Anthropic pricing page and Bedrock docs, checked
  // 2026-12-07; aws.amazon.com was not reachable to cross-check). Flat entry,
  // same as the other rows: the global rate.
  "anthropic.claude-haiku-4-5-20251001-v1:0":  { input: 1 / 1e6,   output: 5 / 1e6   },
  // Claude 3.7
  "anthropic.claude-3-7-sonnet-20250219-v1:0": { input: 3 / 1e6,   output: 15 / 1e6  },
  // Claude 3.5
  "anthropic.claude-3-5-sonnet-20241022-v2:0": { input: 3 / 1e6,   output: 15 / 1e6  },
  "anthropic.claude-3-5-sonnet-20241022-v1:0": { input: 3 / 1e6,   output: 15 / 1e6  },
  "anthropic.claude-3-5-sonnet-20240620-v1:0": { input: 3 / 1e6,   output: 15 / 1e6  },
  "anthropic.claude-3-5-haiku-20241022-v1:0":  { input: 0.8 / 1e6, output: 4 / 1e6   },
  // Claude 3
  "anthropic.claude-3-opus-20240229-v1:0":     { input: 15 / 1e6,  output: 75 / 1e6  },
  "anthropic.claude-3-sonnet-20240229-v1:0":   { input: 3 / 1e6,   output: 15 / 1e6  },
  "anthropic.claude-3-haiku-20240307-v1:0":    { input: 0.25 / 1e6, output: 1.25 / 1e6 },
};

const BEDROCK_REGION_PREFIX = /^(?:global|us|eu|jp|apac)\./;

function stripBedrockRegionPrefix(model: string): string {
  return model.replace(BEDROCK_REGION_PREFIX, "");
}

function bedrockModelToAnthropicKey(model: string): string {
  return stripBedrockRegionPrefix(model)
    .replace(/^anthropic\./, "")
    .replace(/-v\d+(?::0)?$/, "");
}

/**
 * Picks the longest table key that `modelKey` starts with, so a more specific
 * entry (e.g. "gpt-4o-mini") always wins over a shorter one that also matches
 * as a prefix (e.g. "gpt-4o") regardless of the table's key order. An exact
 * match is just the longest possible prefix, so this needs no separate check.
 */
function longestPrefixMatch<T>(table: Record<string, T>, modelKey: string): T | undefined {
  let bestKey: string | undefined;
  for (const key of Object.keys(table)) {
    if (modelKey.startsWith(key) && (bestKey === undefined || key.length > bestKey.length)) {
      bestKey = key;
    }
  }
  return bestKey !== undefined ? table[bestKey] : undefined;
}

function lookupAnthropicPricing(modelKey: string): { input: number; output: number } | undefined {
  return longestPrefixMatch(ANTHROPIC_PRICING, modelKey);
}

function lookupBedrockPricing(model: string): { input: number; output: number } | undefined {
  const candidates = [model, stripBedrockRegionPrefix(model)];

  for (const id of candidates) {
    const pricing = longestPrefixMatch(BEDROCK_PRICING, id);
    if (pricing) return pricing;
  }

  for (const id of candidates) {
    const pricing = lookupAnthropicPricing(bedrockModelToAnthropicKey(id));
    if (pricing) return pricing;
  }

  return undefined;
}

const OPENAI_PRICING: Record<string, { input: number; output: number }> = {
  "gpt-4o":           { input: 5 / 1e6,    output: 15 / 1e6  },
  "gpt-4o-mini":      { input: 0.15 / 1e6, output: 0.6 / 1e6 },
  "gpt-4-turbo":      { input: 10 / 1e6,   output: 30 / 1e6  },
  "o1":               { input: 15 / 1e6,   output: 60 / 1e6  },
  "o1-mini":          { input: 3 / 1e6,    output: 12 / 1e6  },
  "o3-mini":          { input: 1.1 / 1e6,  output: 4.4 / 1e6 },
  "o3":               { input: 10 / 1e6,   output: 40 / 1e6  },
};

// Local / subscription providers — cost tracking not applicable. Derived from
// the provider registry rather than hand-listed, so a newly added local
// provider cannot be priced as metered by omission.
const FREE_PROVIDERS = FREE_PROVIDER_IDS;

const CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * OpenRouter publishes its catalogue over HTTP, so prices are fetched once and
 * held. This was a pair of module-level `let`s, which made every test that
 * warmed the cache change what the next test saw. It is now one object with a
 * `reset()`, so the mutable state has a name and a boundary.
 */
class PricingCache {
  private entries: Map<string, { input: number; output: number }> | null = null;
  private fetchedAt = 0;

  /** The cached catalogue while it is still fresh, else null. */
  fresh(): Map<string, { input: number; output: number }> | null {
    if (this.entries && Date.now() - this.fetchedAt < CACHE_TTL_MS) return this.entries;
    return null;
  }

  /** The cached catalogue regardless of age — the fallback when a refetch fails. */
  stale(): Map<string, { input: number; output: number }> | null {
    return this.entries;
  }

  set(entries: Map<string, { input: number; output: number }>): void {
    this.entries = entries;
    this.fetchedAt = Date.now();
  }

  reset(): void {
    this.entries = null;
    this.fetchedAt = 0;
  }
}

const openrouterPricing = new PricingCache();

/** Drop the cached OpenRouter catalogue (used by tests, and after a config change). */
export function resetPricingCache(): void {
  openrouterPricing.reset();
}

async function fetchOpenRouterPricing(): Promise<Map<string, { input: number; output: number }>> {
  const cached = openrouterPricing.fresh();
  if (cached) return cached;
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json() as {
      data: Array<{ id: string; pricing?: { prompt?: string; completion?: string } }>;
    };
    const map = new Map<string, { input: number; output: number }>();
    for (const m of data.data) {
      const inp = parseFloat(m.pricing?.prompt ?? "0");
      const out = parseFloat(m.pricing?.completion ?? "0");
      if (inp >= 0 && out >= 0) map.set(m.id, { input: inp, output: out });
    }
    openrouterPricing.set(map);
    log.info(`[cost] OpenRouter pricing loaded (${map.size} models)`);
    return map;
  } catch (e) {
    log.warn("[cost] OpenRouter pricing fetch failed:", String(e));
    return openrouterPricing.stale() ?? new Map();
  }
}

/**
 * Price lookup that never performs I/O. OpenRouter is only priced when its
 * catalogue is already cached, so callers on a hot path (budget accounting)
 * stay synchronous.
 */
function lookupPricingSync(
  model: string,
  provider: string,
): { input: number; output: number } | undefined {
  // Callers on the budget path may not know the model (a stubbed client, a
  // provider that omits it) — unknown means unpriced, never free.
  if (typeof model !== "string" || model === "") return undefined;
  if (FREE_PROVIDERS.has(provider)) return undefined;
  if (provider === "anthropic") return lookupAnthropicPricing(model);
  if (provider === "bedrock") return lookupBedrockPricing(model);
  if (provider === "openai") return longestPrefixMatch(OPENAI_PRICING, model);
  if (provider === "openrouter") return openrouterPricing.stale()?.get(model);
  return undefined;
}

/**
 * Load any pricing this provider needs before the run starts.
 *
 * Only OpenRouter fetches its catalogue at runtime. Until that fetch lands,
 * `lookupPricingSync` returns undefined for every OpenRouter model — which
 * means the spend cap silently counts nothing. Warming the cache up front is
 * what makes `SHOAL_MAX_USD` real for OpenRouter users.
 *
 * Returns false when pricing could not be loaded, so the caller can say the cap
 * is unenforceable rather than pretend it is holding.
 */
export async function warmPricingCache(provider: string): Promise<boolean> {
  if (provider !== "openrouter") return true;
  const map = await fetchOpenRouterPricing();
  return map.size > 0;
}

/**
 * Synchronous cost estimate. Returns null when the model/provider has no known
 * price — callers must treat null as "unknown", not as "free".
 */
export function estimateCostSync(
  model: string,
  provider: string,
  inputTokens: number,
  outputTokens: number,
): number | null {
  const pricing = lookupPricingSync(model, provider);
  if (!pricing) return null;
  return pricing.input * inputTokens + pricing.output * outputTokens;
}

export async function estimateCost(
  model: string,
  provider: string,
  inputTokens: number,
  outputTokens: number,
): Promise<number | null> {
  if (FREE_PROVIDERS.has(provider)) return null;

  if (provider === "openrouter") {
    const map = await fetchOpenRouterPricing();
    const pricing = map.get(model);
    if (!pricing) return null;
    return pricing.input * inputTokens + pricing.output * outputTokens;
  }

  return estimateCostSync(model, provider, inputTokens, outputTokens);
}

export function formatCostUSD(usd: number | null | undefined): string {
  if (usd == null) return "—";
  if (usd < 0.0001) return "< $0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
