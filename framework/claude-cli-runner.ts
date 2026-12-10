/**
 * Claude CLI / Agent SDK runner.
 * Uses the official Claude Code login; does not read or store OAuth tokens.
 *
 * `@anthropic-ai/claude-agent-sdk` is an optional peerDependency (~200MB,
 * non-OSI licence) needed only when `LLM_PROVIDER=claude-cli` — so it is
 * imported dynamically here rather than statically, letting everyone else
 * install shoal without it.
 */
import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import type { query as QueryFnType } from "@anthropic-ai/claude-agent-sdk";
import { ToolSessionNoOpError, type SessionTool, type ToolSessionResult, type UserPrompt } from "./tool-types";
import { withOutputLanguage } from "./language";
import * as log from "./log";

export const SHOAL_MCP_SERVER = "shoal";

export type QueryFn = typeof QueryFnType;

async function loadClaudeAgentSdk(): Promise<typeof import("@anthropic-ai/claude-agent-sdk")> {
  try {
    return await import("@anthropic-ai/claude-agent-sdk");
  } catch {
    throw new Error(
      "LLM_PROVIDER=claude-cli requires the optional package @anthropic-ai/claude-agent-sdk — " +
        "run: npm install @anthropic-ai/claude-agent-sdk",
    );
  }
}

export interface ClaudeCliRunnerOptions {
  model: string;
  system: string;
  userPrompt: UserPrompt;
  tools: SessionTool[];
  maxIterations: number;
  maxTokens?: number;
  onAfterTools?: (ctx: {
    toolUses: { name: string; input: Record<string, unknown>; id: string }[];
    results: Anthropic.ToolResultBlockParam[];
    iteration: number;
    maxIterations: number;
  }) => void | Promise<void>;
  shouldStop?: (ctx: {
    toolUses: { name: string; input: Record<string, unknown>; id: string }[];
    iteration: number;
  }) => boolean;
  /** See ToolSessionParams.continueWith. When set, the session also stops at maxIterations actions. */
  continueWith?: (remaining: number) => string | null;
  /** Injectable for tests. */
  queryFn?: QueryFn;
}

function jsonSchemaNodeToZod(schema: Record<string, unknown> | undefined): z.ZodTypeAny {
  if (!schema) return z.unknown();
  const description = typeof schema.description === "string" ? schema.description : undefined;
  const withDescription = (field: z.ZodTypeAny) => (description ? field.describe(description) : field);

  if (schema.type === "string" && Array.isArray(schema.enum)) {
    const values = schema.enum.filter((value): value is string => typeof value === "string");
    if (values.length > 0) return withDescription(z.enum(values as [string, ...string[]]));
  }

  switch (schema.type) {
    case "string":
      return withDescription(z.string());
    case "number":
    case "integer":
      return withDescription(z.number());
    case "boolean":
      return withDescription(z.boolean());
    case "array": {
      const items = schema.items;
      const itemSchema =
        items && typeof items === "object" && !Array.isArray(items)
          ? jsonSchemaNodeToZod(items as Record<string, unknown>)
          : z.unknown();
      return withDescription(z.array(itemSchema));
    }
    case "object":
      // z.record(z.unknown()) makes tools/list throw, and the CLI then drops every
      // tool on that server — including the ones the model needs to open a page.
      return withDescription(z.object(jsonSchemaToZodShape(schema)));
    default:
      return withDescription(z.unknown());
  }
}

export function jsonSchemaToZodShape(schema: Record<string, unknown>): Record<string, z.ZodTypeAny> {
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, prop] of Object.entries(properties)) {
    if (!prop || typeof prop !== "object") {
      shape[key] = z.unknown();
      continue;
    }
    let field = jsonSchemaNodeToZod(prop);
    if (!required.has(key)) field = field.optional();
    shape[key] = field;
  }

  return shape;
}

function toMcpContent(result: string | Anthropic.ToolResultBlockParam["content"]): Array<
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
> {
  if (typeof result === "string") {
    return [{ type: "text", text: result }];
  }
  if (!Array.isArray(result)) {
    return [{ type: "text", text: String(result ?? "") }];
  }
  const out: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
  for (const block of result) {
    if (!block || typeof block !== "object") continue;
    const b = block as unknown as Record<string, unknown>;
    if (b.type === "text" && typeof b.text === "string") {
      out.push({ type: "text", text: b.text });
    } else if (b.type === "image") {
      const source = b.source as { type?: string; media_type?: string; data?: string } | undefined;
      if (source?.type === "base64" && typeof source.data === "string") {
        out.push({
          type: "image",
          data: source.data,
          mimeType: source.media_type ?? "image/png",
        });
      }
    }
  }
  return out.length > 0 ? out : [{ type: "text", text: "" }];
}

export function fqToolName(name: string): string {
  return `mcp__${SHOAL_MCP_SERVER}__${name}`;
}

export function bareToolName(fqOrBare: string): string {
  const prefix = `mcp__${SHOAL_MCP_SERVER}__`;
  return fqOrBare.startsWith(prefix) ? fqOrBare.slice(prefix.length) : fqOrBare;
}

type UserTurn = { type: "user"; message: Anthropic.MessageParam; parent_tool_use_id: null };

function userTurn(userPrompt: UserPrompt): UserTurn {
  const content =
    typeof userPrompt === "string"
      ? userPrompt
      : (userPrompt as Anthropic.ContentBlockParam[]);
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
}

async function* multimodalPrompt(userPrompt: UserPrompt): AsyncGenerator<UserTurn> {
  yield userTurn(userPrompt);
}

/** User turns for one streamed session: the first prompt, then whatever is sent until close. */
function userTurnChannel(first: UserPrompt) {
  const pending: UserTurn[] = [userTurn(first)];
  let wake: (() => void) | undefined;
  let closed = false;
  return {
    async *turns(): AsyncGenerator<UserTurn> {
      for (;;) {
        const next = pending.shift();
        if (next) {
          yield next;
        } else if (closed) {
          return;
        } else {
          await new Promise<void>((resolve) => { wake = resolve; });
        }
      }
    },
    send(text: string) {
      pending.push(userTurn(text));
      wake?.();
    },
    close() {
      closed = true;
      wake?.();
    },
  };
}

export async function runClaudeCliSession(opts: ClaudeCliRunnerOptions): Promise<ToolSessionResult> {
  const { createSdkMcpServer, tool, query: defaultQuery } = await loadClaudeAgentSdk();

  const toolCaptures: Record<string, unknown> = {};
  let iteration = 0;
  const abort = new AbortController();
  const queryFn = opts.queryFn ?? defaultQuery;

  const mcpTools = opts.tools.map((t) => {
    const shape = jsonSchemaToZodShape(t.input_schema);
    // tool() requires a ZodRawShape; empty schemas get a dummy optional field
    const inputSchema = Object.keys(shape).length > 0 ? shape : { _empty: z.unknown().optional() };

    return tool(
      t.name,
      t.description || t.name,
      inputSchema,
      async (args) => {
        iteration++;
        const input = { ...(args as Record<string, unknown>) };
        delete input._empty;
        toolCaptures[t.name] = input;

        const toolUse = { name: t.name, input, id: `cli_${iteration}_${t.name}` };
        const budgetUsed = opts.continueWith !== undefined && iteration >= opts.maxIterations;
        if (opts.shouldStop?.({ toolUses: [toolUse], iteration }) || budgetUsed) {
          // Still execute so captures are populated, then abort after return.
          queueMicrotask(() => abort.abort());
        }

        let result: string | Anthropic.ToolResultBlockParam["content"];
        try {
          result = await t.execute(input);
        } catch (e) {
          return {
            content: [{ type: "text" as const, text: `Error: ${String(e)}` }],
            isError: true,
          };
        }

        const toolResultBlock: Anthropic.ToolResultBlockParam = {
          type: "tool_result",
          tool_use_id: toolUse.id,
          content: result,
        };
        const results = [toolResultBlock];
        await opts.onAfterTools?.({
          toolUses: [toolUse],
          results,
          iteration,
          maxIterations: opts.maxIterations,
        });
        // onAfterTools may mutate results[0].content
        return { content: toMcpContent(results[0].content) };
      },
    );
  });

  const server = createSdkMcpServer({
    name: SHOAL_MCP_SERVER,
    version: "1.0.0",
    tools: mcpTools,
    // Tool search defers MCP tools out of the turn-1 prompt. Built-ins are
    // disabled below, so a deferred shoal tool can never be discovered.
    alwaysLoad: true,
  });

  const allowedTools = opts.tools.map((t) => fqToolName(t.name));
  // Wildcard also listed so newly added shoal tools stay auto-approved
  if (allowedTools.length > 0) allowedTools.push(`mcp__${SHOAL_MCP_SERVER}__*`);

  const singlePrompt =
    typeof opts.userPrompt === "string"
      ? opts.userPrompt
      : multimodalPrompt(opts.userPrompt);

  let text = "";
  let numTurns = 0;
  // One retry: a claude-cli turn can return success without invoking MCP tools.
  const maxAttempts = opts.tools.length > 0 ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let ranOutOfTurns = false;
    const channel = opts.continueWith ? userTurnChannel(opts.userPrompt) : null;
    const prompt = channel ? channel.turns() : singlePrompt;
    let actionsAtLastResult = iteration;
    try {
      for await (const message of queryFn({
        prompt,
        options: {
          model: opts.model,
          systemPrompt: withOutputLanguage(opts.system),
          tools: [], // disable Claude Code built-ins
          mcpServers: { [SHOAL_MCP_SERVER]: server },
          allowedTools,
          permissionMode: "dontAsk",
          // The subprocess cwd is the app under test. Without isolation it
          // loads that repo's CLAUDE.md and the operator's MCP servers, and
          // the model never sees shoal's tools.
          settingSources: [],
          strictMcpConfig: true,
          settings: { disableClaudeAiConnectors: true },
          maxTurns: opts.maxIterations,
          abortController: abort,
          env: {
            ...process.env,
            CLAUDE_AGENT_SDK_CLIENT_APP: "shoal/claude-cli",
          },
        },
      })) {
        if (message.type === "result") {
          numTurns = message.num_turns ?? numTurns;
          if (message.subtype === "success" && "result" in message && typeof message.result === "string") {
            text = message.result;
          } else if (message.subtype === "error_max_turns" && opts.tools.length > 0) {
            // The turn budget ran out, as when the Messages loop reaches
            // maxIterations: the session ends with what the tools captured.
            // A text-only session can only run out by reaching for tools it
            // was never given, so that still fails below.
            ranOutOfTurns = true;
          } else if (message.subtype !== "success" && "errors" in message) {
            const errors = (message as { errors?: string[] }).errors;
            if (errors?.length) {
              throw new Error(`Claude CLI session failed: ${errors.join("; ")}`);
            }
          }
          if (channel && opts.continueWith) {
            const calledTools = iteration > actionsAtLastResult;
            actionsAtLastResult = iteration;
            const next = message.subtype === "success" && calledTools && iteration < opts.maxIterations
              ? opts.continueWith(opts.maxIterations - iteration)
              : null;
            if (next === null) channel.close();
            else channel.send(next);
          }
        } else if (message.type === "assistant" && "message" in message) {
          const content = (message as { message?: { content?: unknown[] } }).message?.content;
          if (Array.isArray(content)) {
            const parts = content
              .filter((b): b is { type: "text"; text: string } =>
                !!b && typeof b === "object" && (b as { type?: string }).type === "text"
              )
              .map((b) => b.text);
            if (parts.length) text = parts.join("\n");
          }
        }
      }
    } catch (e) {
      if (abort.signal.aborted) {
        // Early stop via shouldStop — treat as success with captures
        return { text, toolCaptures, iterations: iteration || numTurns || 1 };
      }
      // The CLI exits non-zero after an error_max_turns result, and the SDK
      // rethrows that result as "Claude Code returned an error result".
      if (!ranOutOfTurns) throw e;
    }

    const calledNoTools = opts.tools.length > 0 && iteration === 0;
    if (!calledNoTools) break;
    if (attempt < maxAttempts) {
      log.warn("[claude-cli] tool session ended without calling any tools; retrying once");
      continue;
    }
    throw new ToolSessionNoOpError();
  }

  return {
    text,
    toolCaptures,
    iterations: iteration || numTurns || 1,
  };
}
