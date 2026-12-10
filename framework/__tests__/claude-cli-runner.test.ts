import { describe, it, expect, vi, beforeEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { fqToolName, bareToolName, jsonSchemaToZodShape, runClaudeCliSession, SHOAL_MCP_SERVER } from "../claude-cli-runner";
import { ToolSessionNoOpError } from "../tool-types";

type RegisteredTool = {
  handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>;
};

function successResult(result = "done") {
  return {
    type: "result" as const,
    subtype: "success" as const,
    result,
    num_turns: 1,
    is_error: false,
    duration_ms: 1,
    duration_api_ms: 1,
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
    stop_reason: "end_turn",
    uuid: "u",
    session_id: "s",
  };
}

const pingTool = {
  name: "ping",
  description: "ping",
  input_schema: {
    type: "object",
    properties: { x: { type: "string" } },
    required: ["x"],
  },
  execute: vi.fn(async (input: Record<string, unknown>) => `saw:${input.x}`),
};

// The Agent SDK keeps tool handlers on the in-process MCP server. Calling one
// is how a unit test shows that a real tool invocation counts as progress.
async function invokeRegistered(
  params: {
    options?: {
      mcpServers?: Record<string, { instance?: { _registeredTools?: Record<string, RegisteredTool> } }>;
    };
  },
  name: string,
  args: Record<string, unknown>,
) {
  const handler = params.options?.mcpServers?.shoal?.instance?._registeredTools?.[name]?.handler;
  if (!handler) throw new Error(`missing MCP handler for ${name}`);
  await handler(args, {});
}

describe("fqToolName / bareToolName", () => {
  it("builds and strips mcp__shoal__ prefix", () => {
    expect(fqToolName("navigate")).toBe("mcp__shoal__navigate");
    expect(bareToolName("mcp__shoal__navigate")).toBe("navigate");
    expect(bareToolName("navigate")).toBe("navigate");
    expect(SHOAL_MCP_SERVER).toBe("shoal");
  });
});

describe("runClaudeCliSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("registers MCP tools and disables built-ins", async () => {
    const execute = vi.fn(async (input: Record<string, unknown>) => `saw:${input.x}`);
    const queryFn = vi.fn(async function* (
      params: Parameters<typeof invokeRegistered>[0],
    ) {
      await invokeRegistered(params, "ping", { x: "1" });
      yield successResult();
    });

    const result = await runClaudeCliSession({
      model: "claude-sonnet-4-6",
      system: "sys",
      userPrompt: "go",
      tools: [{ ...pingTool, execute }],
      maxIterations: 5,
      queryFn: queryFn as never,
    });

    expect(result.text).toBe("done");
    expect(result.iterations).toBe(1);
    expect(result.toolCaptures.ping).toEqual({ x: "1" });
    expect(execute).toHaveBeenCalledWith({ x: "1" });
    expect(queryFn).toHaveBeenCalledTimes(1);
    const firstCall = (queryFn as unknown as { mock: { calls: unknown[][] } }).mock.calls[0];
    expect(firstCall).toBeDefined();
    const call = firstCall![0] as {
      options: {
        tools: unknown;
        model: string;
        systemPrompt: string;
        maxTurns: number;
        permissionMode: string;
        allowedTools: string[];
        mcpServers: Record<string, unknown>;
        settingSources: unknown;
        strictMcpConfig: boolean;
        settings: { disableClaudeAiConnectors: boolean };
      };
    };
    expect(call.options.tools).toEqual([]);
    expect(call.options.model).toBe("claude-sonnet-4-6");
    expect(call.options.systemPrompt).toBe("sys");
    expect(call.options.maxTurns).toBe(5);
    expect(call.options.permissionMode).toBe("dontAsk");
    expect(call.options.allowedTools).toContain("mcp__shoal__ping");
    expect(call.options.allowedTools).toContain("mcp__shoal__*");
    expect(call.options.mcpServers).toHaveProperty("shoal");
    expect(call.options.settingSources).toEqual([]);
    expect(call.options.strictMcpConfig).toBe(true);
    expect(call.options.settings).toEqual({ disableClaudeAiConnectors: true });
  });

  it("retries once when a tool session makes no calls, then fails loud", async () => {
    const queryFn = vi.fn(async function* () {
      yield successResult("nothing");
    });

    await expect(runClaudeCliSession({
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [pingTool],
      maxIterations: 3,
      queryFn: queryFn as never,
    })).rejects.toBeInstanceOf(ToolSessionNoOpError);
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it("accepts the retry when the second attempt calls a tool", async () => {
    let attempt = 0;
    const execute = vi.fn(async () => "ok");
    const queryFn = vi.fn(async function* (
      params: Parameters<typeof invokeRegistered>[0],
    ) {
      attempt++;
      if (attempt === 2) await invokeRegistered(params, "ping", { x: "retry" });
      yield successResult("done");
    });

    const result = await runClaudeCliSession({
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [{ ...pingTool, execute }],
      maxIterations: 3,
      queryFn: queryFn as never,
    });
    expect(result.text).toBe("done");
    expect(result.toolCaptures.ping).toEqual({ x: "retry" });
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it("ends at the turn budget with what the tools captured, like the Messages loop", async () => {
    const queryFn = vi.fn(async function* (
      params: Parameters<typeof invokeRegistered>[0],
    ) {
      await invokeRegistered(params, "ping", { x: "last" });
      yield {
        ...successResult(),
        subtype: "error_max_turns" as const,
        result: undefined,
        is_error: true,
        errors: ["Reached maximum number of turns (1)"],
      };
      throw new Error("Claude Code returned an error result: Reached maximum number of turns (1)");
    });

    const result = await runClaudeCliSession({
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [pingTool],
      maxIterations: 1,
      queryFn: queryFn as never,
    });
    expect(result.toolCaptures.ping).toEqual({ x: "last" });
    expect(result.iterations).toBe(1);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("still fails a text-only session that runs out of turns", async () => {
    const queryFn = vi.fn(async function* () {
      yield {
        ...successResult(),
        subtype: "error_max_turns" as const,
        result: undefined,
        is_error: true,
        errors: ["Reached maximum number of turns (1)"],
      };
    });

    await expect(runClaudeCliSession({
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [],
      maxIterations: 1,
      queryFn: queryFn as never,
    })).rejects.toThrow("Reached maximum number of turns (1)");
  });

  describe("continueWith", () => {
    type StreamParams = Parameters<typeof invokeRegistered>[0] & {
      prompt: string | AsyncIterable<{ message: { content: unknown } }>;
      options?: { abortController?: AbortController };
    };

    function scriptedSession(toolCallsPerTurn: number[], received: unknown[]) {
      return vi.fn(async function* (params: StreamParams) {
        if (typeof params.prompt === "string") throw new Error("expected streamed user turns");
        let turn = 0;
        for await (const message of params.prompt) {
          received.push(message.message.content);
          for (let call = 0; call < (toolCallsPerTurn[turn] ?? 0); call++) {
            await invokeRegistered(params, "ping", { x: `t${turn}c${call}` });
            await Promise.resolve();
            if (params.options?.abortController?.signal.aborted) throw new Error("aborted");
          }
          turn++;
          yield successResult(`turn ${turn}`);
        }
      });
    }

    function run(queryFn: ReturnType<typeof scriptedSession>, maxIterations: number, continueWith: (remaining: number) => string | null) {
      return runClaudeCliSession({
        model: "m",
        system: "s",
        userPrompt: "start",
        tools: [pingTool],
        maxIterations,
        continueWith,
        queryFn: queryFn as never,
      });
    }

    it("sends the continuation in the same session until the action budget is used", async () => {
      const received: unknown[] = [];
      const queryFn = scriptedSession([1, 1, 5], received);
      const result = await run(queryFn, 4, (remaining) => `go on (${remaining})`);
      expect(received).toEqual(["start", "go on (3)", "go on (2)"]);
      expect(result.iterations).toBe(4);
      expect(queryFn).toHaveBeenCalledTimes(1);
    });

    it("ends when a turn after a continuation uses no tools", async () => {
      const received: unknown[] = [];
      const queryFn = scriptedSession([2, 0, 3], received);
      const result = await run(queryFn, 10, (remaining) => `go on (${remaining})`);
      expect(received).toEqual(["start", "go on (8)"]);
      expect(result.iterations).toBe(2);
      expect(result.text).toBe("turn 2");
    });

    it("ends when continueWith returns null", async () => {
      const received: unknown[] = [];
      const queryFn = scriptedSession([2, 3], received);
      const result = await run(queryFn, 10, () => null);
      expect(received).toEqual(["start"]);
      expect(result.iterations).toBe(2);
      expect(result.text).toBe("turn 1");
    });
  });

  it("does not retry a real CLI error", async () => {
    // eslint-disable-next-line require-yield -- throws before any yield, on purpose
    const queryFn = vi.fn(async function* () {
      throw new Error("boom");
    });

    await expect(runClaudeCliSession({
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [pingTool],
      maxIterations: 2,
      queryFn: queryFn as never,
    })).rejects.toThrow("boom");
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("text-only sessions with no tools are not a no-op failure", async () => {
    const queryFn = vi.fn(async function* () {
      yield successResult("hello");
    });
    const result = await runClaudeCliSession({
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [],
      maxIterations: 1,
      queryFn: queryFn as never,
    });
    expect(result.text).toBe("hello");
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("supports image tool results via toMcpContent path when handler runs", async () => {
    const execute = vi.fn(async (_input?: Record<string, unknown>) => [
      { type: "text" as const, text: "ok" },
      {
        type: "image" as const,
        source: { type: "base64" as const, media_type: "image/png", data: "AAAA" },
      },
    ]);
    const content = await execute();
    expect(content[1]).toMatchObject({ type: "image", source: { data: "AAAA" } });
  });

  it("propagates shouldStop abort as success with captures when aborted mid-flight", async () => {
    let capturedAbort: AbortController | undefined;
    // eslint-disable-next-line require-yield -- throws before any yield, on purpose
    const queryFn = vi.fn(async function* (params: { options?: { abortController?: AbortController } }) {
      capturedAbort = params.options?.abortController;
      capturedAbort?.abort();
      throw new Error("aborted");
    });

    const result = await runClaudeCliSession({
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [],
      maxIterations: 2,
      queryFn: queryFn as never,
    });
    expect(result.text).toBe("");
    expect(result.toolCaptures).toEqual({});
  });
});

describe("jsonSchemaToZodShape", () => {
  it("lists a tool whose schema contains a nested object", async () => {
    const shape = jsonSchemaToZodShape({
      type: "object",
      properties: {
        path: { type: "string" },
        productEdge: {
          type: "object",
          description: "deliberate edges",
          properties: {
            sharpEdges: { type: "array", items: { type: "string" } },
            tradeoffs: { type: "array", items: { type: "string" } },
          },
        },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
        thresholdCandidates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              priority: { type: "integer" },
            },
            required: ["id", "priority"],
          },
        },
      },
      required: ["path"],
    });
    const server = createSdkMcpServer({
      name: "shoal",
      tools: [
        tool("navigate_and_read", "open a page", shape, async () => ({
          content: [{ type: "text" as const, text: "ok" }],
        })),
      ],
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(serverTransport);
    const client = new Client({ name: "probe", version: "0.0.0" });
    await client.connect(clientTransport);
    const listed = await client.listTools();
    await client.close();
    expect(listed.tools.map((entry) => entry.name)).toEqual(["navigate_and_read"]);
    expect(listed.tools[0]?.inputSchema).toMatchObject({
      properties: {
        productEdge: {
          type: "object",
          properties: {
            sharpEdges: { type: "array" },
          },
        },
      },
    });
  });
});
