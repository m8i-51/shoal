import { describe, it, expect, vi, beforeEach } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";

vi.mock("../claude-cli-runner", () => ({
  runClaudeCliSession: vi.fn(),
}));

vi.mock("../llm-retry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llm-retry")>();
  return {
    ...actual,
    createMessageWithRetry: vi.fn(),
  };
});

import { runToolSession, completeText, captureStructuredTool } from "../tool-session";
import { runClaudeCliSession } from "../claude-cli-runner";
import { createMessageWithRetry } from "../llm-retry";
import * as log from "../log";

function textMsg(text: string): Anthropic.Message {
  return {
    id: "m",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text }],
    model: "m",
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  } as Anthropic.Message;
}

function toolUseMsg(name: string, input: Record<string, unknown>): Anthropic.Message {
  return {
    id: "m",
    type: "message",
    role: "assistant",
    content: [{ type: "tool_use", id: "tu1", name, input }],
    model: "m",
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  } as Anthropic.Message;
}

describe("runToolSession", () => {
  beforeEach(() => {
    vi.mocked(createMessageWithRetry).mockReset();
    vi.mocked(runClaudeCliSession).mockReset();
  });

  it("claude-cli は runClaudeCliSession に委譲する", async () => {
    vi.mocked(runClaudeCliSession).mockResolvedValue({
      text: "cli",
      toolCaptures: { a: 1 },
      iterations: 2,
    });
    const result = await runToolSession({
      provider: "claude-cli",
      model: "claude-sonnet-4-6",
      system: "s",
      userPrompt: "u",
      tools: [],
      maxIterations: 3,
    });
    expect(result.text).toBe("cli");
    expect(runClaudeCliSession).toHaveBeenCalled();
    expect(createMessageWithRetry).not.toHaveBeenCalled();
  });

  it("Messages 経路で tool_use を実行し capture する", async () => {
    const execute = vi.fn(async () => "ok");
    vi.mocked(createMessageWithRetry)
      .mockResolvedValueOnce(toolUseMsg("ping", { n: 1 }))
      .mockResolvedValueOnce(textMsg("bye"));

    const result = await runToolSession({
      provider: "anthropic",
      client: { createMessage: vi.fn() },
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [
        {
          name: "ping",
          description: "p",
          input_schema: { type: "object", properties: {} },
          execute,
        },
      ],
      maxIterations: 5,
    });

    expect(execute).toHaveBeenCalledWith({ n: 1 });
    expect(result.toolCaptures.ping).toEqual({ n: 1 });
    expect(result.text).toBe("bye");
    expect(result.iterations).toBe(2);
  });

  it("shouldStop で早期終了する（Messages・execute 後）", async () => {
    const execute = vi.fn(async () => "ok");
    vi.mocked(createMessageWithRetry).mockResolvedValueOnce(
      toolUseMsg("output_spec", { appName: "x" })
    );

    const result = await runToolSession({
      provider: "anthropic",
      client: { createMessage: vi.fn() },
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [
        {
          name: "output_spec",
          description: "o",
          input_schema: { type: "object", properties: {} },
          execute,
        },
      ],
      maxIterations: 8,
      shouldStop: ({ toolUses }) => toolUses.some((t) => t.name === "output_spec"),
    });

    expect(result.toolCaptures.output_spec).toEqual({ appName: "x" });
    expect(execute).toHaveBeenCalled();
    expect(createMessageWithRetry).toHaveBeenCalledTimes(1);
  });

  it("onAfterTools が results を書き換えられる", async () => {
    const execute = vi.fn(async () => "raw");
    vi.mocked(createMessageWithRetry)
      .mockResolvedValueOnce(toolUseMsg("ping", {}))
      .mockResolvedValueOnce(textMsg("done"));

    await runToolSession({
      provider: "anthropic",
      client: { createMessage: vi.fn() },
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [
        { name: "ping", description: "p", input_schema: { type: "object", properties: {} }, execute },
      ],
      maxIterations: 5,
      onAfterTools: ({ results }) => {
        results[0].content = `${results[0].content}\n[hint]`;
      },
    });

    expect(createMessageWithRetry).toHaveBeenCalledTimes(2);
    const secondParams = vi.mocked(createMessageWithRetry).mock.calls[1][1];
    const toolResultMsg = secondParams.messages.find(
      (m) =>
        m.role === "user" &&
        Array.isArray(m.content) &&
        m.content[0] &&
        typeof m.content[0] === "object" &&
        (m.content[0] as { type?: string }).type === "tool_result"
    );
    expect(toolResultMsg).toBeDefined();
    const block = (toolResultMsg!.content as Anthropic.ToolResultBlockParam[])[0];
    expect(block.content).toBe("raw\n[hint]");
  });
});

describe("completeText / captureStructuredTool", () => {
  beforeEach(() => {
    vi.mocked(createMessageWithRetry).mockReset();
  });

  it("completeText は最終テキストを返す", async () => {
    vi.mocked(createMessageWithRetry).mockResolvedValueOnce(textMsg("hello"));
    const text = await completeText({
      provider: "anthropic",
      client: { createMessage: vi.fn() },
      model: "m",
      system: "s",
      userPrompt: "u",
    });
    expect(text).toBe("hello");
  });

  it("captureStructuredTool は tool input を返す", async () => {
    vi.mocked(createMessageWithRetry).mockResolvedValueOnce(
      toolUseMsg("output_scenarios", { scenarios: [] })
    );
    const captured = await captureStructuredTool({
      provider: "anthropic",
      client: { createMessage: vi.fn() },
      model: "m",
      system: "s",
      userPrompt: "u",
      tool: {
        name: "output_scenarios",
        description: "o",
        input_schema: { type: "object", properties: {} },
        execute: async () => "ok",
      },
    });
    expect(captured).toEqual({ scenarios: [] });
  });
});

function stoppedMsg(stop_reason: string, extra: Record<string, unknown> = {}): Anthropic.Message {
  return {
    id: "m",
    type: "message",
    role: "assistant",
    content: [{ type: "thinking", thinking: "", signature: "sig" }],
    model: "m",
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
    ...extra,
  } as unknown as Anthropic.Message;
}

describe("runToolSession — max_tokens / refusal で終わったターン", () => {
  beforeEach(() => {
    vi.mocked(createMessageWithRetry).mockReset();
  });

  async function runOnce(): Promise<string> {
    const result = await completeText({
      provider: "anthropic",
      client: { createMessage: vi.fn() },
      model: "claude-haiku-5-5",
      system: "s",
      userPrompt: "u",
    });
    return result;
  }

  it("max_tokens で止まったら警告を出す", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    vi.mocked(createMessageWithRetry).mockResolvedValueOnce(stoppedMsg("max_tokens"));
    expect(await runOnce()).toBe("");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("max_tokens"));
    warn.mockRestore();
  });

  it("refusal で止まったら分類つきで警告を出す", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    vi.mocked(createMessageWithRetry).mockResolvedValueOnce(
      stoppedMsg("refusal", { stop_details: { type: "refusal", category: "cyber", explanation: null } }),
    );
    expect(await runOnce()).toBe("");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("category: cyber"));
    warn.mockRestore();
  });

  it("end_turn では警告を出さない", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    vi.mocked(createMessageWithRetry).mockResolvedValueOnce(textMsg("ok"));
    expect(await runOnce()).toBe("ok");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("runToolSession — continueWith（Messages 経路）", () => {
  beforeEach(() => {
    vi.mocked(createMessageWithRetry).mockReset();
  });

  const ping = {
    name: "ping",
    description: "p",
    input_schema: { type: "object", properties: {} },
    execute: async () => "ok",
  };

  function run(maxIterations: number, continueWith?: (remaining: number) => string | null) {
    return runToolSession({
      provider: "anthropic",
      client: { createMessage: vi.fn() },
      model: "m",
      system: "s",
      userPrompt: "u",
      tools: [ping],
      maxIterations,
      continueWith,
    });
  }

  it("ツールを使ったあとテキストだけで終わったターンには続きの依頼を送り、セッションを続ける", async () => {
    const replies = [
      toolUseMsg("ping", {}),
      textMsg("one task done"),
      toolUseMsg("ping", {}),
      textMsg("another done"),
      textMsg("nothing more"),
    ];
    const lastMessageSent: unknown[] = [];
    vi.mocked(createMessageWithRetry).mockImplementation(async (_client, params) => {
      lastMessageSent.push(structuredClone(params.messages.at(-1)));
      return replies[lastMessageSent.length - 1];
    });

    const result = await run(10, (remaining) => `go on (${remaining})`);

    expect(lastMessageSent[2]).toEqual({ role: "user", content: "go on (8)" });
    expect(lastMessageSent[4]).toEqual({ role: "user", content: "go on (6)" });
    expect(lastMessageSent).toHaveLength(5);
    expect(result.iterations).toBe(5);
    expect(result.text).toBe("nothing more");
  });

  it("続きの依頼の直後にテキストだけのターンが来たら、もう尋ねずに終わる", async () => {
    vi.mocked(createMessageWithRetry)
      .mockResolvedValueOnce(toolUseMsg("ping", {}))
      .mockResolvedValueOnce(textMsg("done"))
      .mockResolvedValueOnce(textMsg("still done"));
    const continueWith = vi.fn((remaining: number) => `go on (${remaining})`);

    const result = await run(10, continueWith);

    expect(continueWith).toHaveBeenCalledTimes(1);
    expect(createMessageWithRetry).toHaveBeenCalledTimes(3);
    expect(result.text).toBe("still done");
  });

  it("continueWith が null を返したら終わる", async () => {
    vi.mocked(createMessageWithRetry)
      .mockResolvedValueOnce(toolUseMsg("ping", {}))
      .mockResolvedValueOnce(textMsg("done"));

    const result = await run(10, () => null);

    expect(createMessageWithRetry).toHaveBeenCalledTimes(2);
    expect(result.text).toBe("done");
  });

  it("maxIterations で止まる", async () => {
    vi.mocked(createMessageWithRetry)
      .mockResolvedValueOnce(toolUseMsg("ping", {}))
      .mockResolvedValueOnce(textMsg("done"))
      .mockResolvedValueOnce(toolUseMsg("ping", {}))
      .mockResolvedValueOnce(textMsg("done again"))
      .mockResolvedValue(toolUseMsg("ping", {}));
    const continueWith = vi.fn((remaining: number) => `go on (${remaining})`);

    const result = await run(4, continueWith);

    expect(createMessageWithRetry).toHaveBeenCalledTimes(4);
    expect(result.iterations).toBe(4);
    expect(continueWith).toHaveBeenCalledTimes(1);
  });

  it("refusal で止まったターンには続きを送らずに終わる", async () => {
    vi.mocked(createMessageWithRetry)
      .mockResolvedValueOnce(toolUseMsg("ping", {}))
      .mockResolvedValueOnce(stoppedMsg("refusal"))
      .mockResolvedValue(toolUseMsg("ping", {}));
    const continueWith = vi.fn((remaining: number) => `go on (${remaining})`);
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});

    await run(10, continueWith);

    expect(continueWith).not.toHaveBeenCalled();
    expect(createMessageWithRetry).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("continueWith がなければテキストだけのターンで終わる", async () => {
    vi.mocked(createMessageWithRetry)
      .mockResolvedValueOnce(toolUseMsg("ping", {}))
      .mockResolvedValueOnce(textMsg("done"))
      .mockResolvedValue(toolUseMsg("ping", {}));

    const result = await run(10);

    expect(createMessageWithRetry).toHaveBeenCalledTimes(2);
    expect(result.text).toBe("done");
  });
});
