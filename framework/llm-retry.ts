import type Anthropic from "@anthropic-ai/sdk";
import type { CreateMessageParams } from "./llm-client";
import { runLog } from "./findings";
import { assertWithinBudget, recordSpend } from "./budget";
import { withOutputLanguage } from "./language";
import { estimateImageTokensInMessages } from "./image-tokens";
import * as log from "./log";

export let rateLimitRetries = 0;

export async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * HTTP statuses worth retrying: 429 (rate limit), Anthropic's 529
 * (overloaded), and the 5xx family a provider or an intermediary proxy can
 * return under load. Client errors (4xx other than 429) mean the request
 * itself is wrong and retrying changes nothing.
 */
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504, 529]);

/** Node/undici error codes for a connection that never reached the server. */
const RETRYABLE_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);

interface RetryableErrorShape {
  status?: number;
  name?: string;
  code?: string;
  cause?: { code?: string };
  headers?: { get?: (key: string) => string | null };
}

/**
 * True for a transient failure worth retrying: a retryable HTTP status, or a
 * network-level error that never got a response at all (a dropped
 * connection, a DNS blip, a timeout). The Anthropic SDK raises the latter as
 * `APIConnectionError` with no `status`, typically wrapping the real cause.
 */
export function isRetryableLLMError(e: unknown): boolean {
  const err = e as RetryableErrorShape;
  if (typeof err?.status === "number") return RETRYABLE_STATUSES.has(err.status);
  if (err?.name === "APIConnectionError" || err?.name === "APIConnectionTimeoutError") return true;
  const code = err?.code ?? err?.cause?.code;
  return typeof code === "string" && RETRYABLE_NETWORK_CODES.has(code);
}

/**
 * Upper bound on how long a single `retry-after` may stall a lane. Without
 * one, a provider (or a caller-supplied `llmBaseUrl`) returning
 * `Retry-After: 3600` — or an HTTP-date hours ahead — would park the agent
 * for that long × remaining retries. Cap sits just above the longest
 * exponential backoff (`backoffMs` at attempt 4 ≈ 50s) so an honest short
 * delay is still honored.
 */
export const MAX_RETRY_AFTER_MS = 60_000;

/**
 * Parse a `retry-after` header value into milliseconds. Per RFC 7231 it is
 * either a delay in seconds or an HTTP-date; `parseInt` on the date form
 * silently returns `NaN` (it starts with a weekday name, not a digit), which
 * used to make a date-form header retry immediately instead of waiting.
 * Returns null when the header is absent or unparseable either way, so the
 * caller falls back to its own backoff rather than waiting `NaN` ms. Values
 * above `MAX_RETRY_AFTER_MS` are clamped — see that constant.
 */
export function parseRetryAfterMs(retryAfter: string | null | undefined): number | null {
  if (!retryAfter) return null;
  const trimmed = retryAfter.trim();
  let ms: number;
  if (/^\d+$/.test(trimmed)) {
    ms = Number(trimmed) * 1000;
  } else {
    const dateMs = Date.parse(trimmed);
    if (!Number.isFinite(dateMs)) return null;
    ms = Math.max(0, dateMs - Date.now());
  }
  if (!Number.isFinite(ms)) return null;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

/**
 * Exponential backoff with a little jitter, so concurrent lanes hitting the
 * same rate limit at the same moment don't all wake up and retry in lockstep.
 */
function backoffMs(attempt: number): number {
  const base = (attempt + 1) * 10000;
  const jitter = Math.floor(Math.random() * 1000);
  return base + jitter;
}

/**
 * Extra `max_tokens` for models that think by default.
 *
 * Claude 5-generation models (Haiku 5.5, Sonnet 5 / 5.5, Opus 5 / 5.5, Fable,
 * Mythos) run adaptive thinking when a request does not set `thinking`, and
 * thinking tokens count toward `max_tokens`. shoal's call sites size
 * `max_tokens` for the visible answer (1024 for a browser turn, 80 for a
 * catalog pick), so on these models thinking alone could use up the cap and
 * the turn would end with `stop_reason: "max_tokens"` before any text or tool
 * call. The cap only bounds a response; it costs nothing when unused.
 */
export const THINKING_HEADROOM_TOKENS = 4096;

const THINKS_BY_DEFAULT = /claude-(?:haiku|sonnet|opus|fable|mythos)-5(?:$|[-@:])/;

export function withThinkingHeadroom(params: CreateMessageParams): CreateMessageParams {
  if (!THINKS_BY_DEFAULT.test(params.model)) return params;
  return { ...params, max_tokens: params.max_tokens + THINKING_HEADROOM_TOKENS };
}

export async function createMessageWithRetry(
  client: { createMessage: (params: CreateMessageParams) => Promise<Anthropic.Message> },
  params: CreateMessageParams,
  retries = 5
): Promise<Anthropic.Message> {
  // SHOAL_LANG is applied here rather than at each prompt-building site: this
  // is the one function every Messages-API call in shoal goes through, so a
  // new lane cannot forget it. No-op when SHOAL_LANG is unset. Thinking
  // headroom is added here for the same reason.
  const localized: CreateMessageParams = withThinkingHeadroom({
    ...params,
    system: withOutputLanguage(params.system),
  });

  for (let i = 0; i < retries; i++) {
    // Checked before *every* attempt, not once per call: a backoff can last
    // tens of seconds, and another lane may exhaust the cap while we wait.
    // Concurrent lanes can still each pass this check before any of them
    // records its spend, so the cap is overshot by at most the calls already in
    // flight — bounded by lane concurrency, not unbounded.
    assertWithinBudget();

    try {
      const response = await client.createMessage(localized);
      const inputTokens = response.usage?.input_tokens ?? 0;
      const outputTokens = response.usage?.output_tokens ?? 0;
      if (runLog?.summary?.cost) {
        runLog.summary.cost.inputTokens += inputTokens;
        runLog.summary.cost.outputTokens += outputTokens;
        // Estimated, and capped at what the provider actually charged for
        // input: an over-estimate that exceeded inputTokens would render the
        // text remainder negative and the whole split untrustworthy.
        runLog.summary.cost.imageInputTokens += Math.min(
          estimateImageTokensInMessages(localized.messages),
          inputTokens,
        );
      }
      recordSpend(
        params.model,
        process.env.LLM_PROVIDER ?? "anthropic",
        inputTokens,
        outputTokens,
      );
      return response;
    } catch (e: unknown) {
      if (isRetryableLLMError(e) && i < retries - 1) {
        const err = e as RetryableErrorShape;
        const waitMs = parseRetryAfterMs(err?.headers?.get?.("retry-after")) ?? backoffMs(i);
        const label = typeof err?.status === "number" ? `status ${err.status}` : (err?.name ?? err?.code ?? "network error");
        log.info(`  [retry] ${label} — waiting ${(waitMs / 1000).toFixed(1)}s (attempt ${i + 1}/${retries})`);
        rateLimitRetries++;
        await sleep(waitMs);
        continue;
      }
      throw e;
    }
  }
  throw new Error("max retries exceeded");
}

/** @deprecated kept for tests that reset the counter via this module path */
export function _resetRateLimitRetriesForTests(): void {
  rateLimitRetries = 0;
}
