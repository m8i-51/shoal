/**
 * Shared tool session types used by Messages API loops and Claude CLI / Agent SDK.
 */
import type Anthropic from "@anthropic-ai/sdk";

export type ToolResultContent = string | Anthropic.ToolResultBlockParam["content"];

export interface SessionTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  execute: (input: Record<string, unknown>) => Promise<ToolResultContent>;
}

export type UserPrompt =
  | string
  | Anthropic.ContentBlockParam[]
  | Anthropic.MessageParam["content"];

export interface ToolSessionParams {
  provider: string;
  model: string;
  system: string;
  userPrompt: UserPrompt;
  tools: SessionTool[];
  maxIterations: number;
  maxTokens?: number;
  /** Called after a batch of tool executions (Messages path) or after each MCP tool (CLI path). */
  onAfterTools?: (ctx: {
    toolUses: { name: string; input: Record<string, unknown>; id: string }[];
    results: Anthropic.ToolResultBlockParam[];
    iteration: number;
    maxIterations: number;
  }) => void | Promise<void>;
  /** Return true to stop the session early (e.g. after output_spec / done). */
  shouldStop?: (ctx: {
    toolUses: { name: string; input: Record<string, unknown>; id: string }[];
    iteration: number;
  }) => boolean;
  /**
   * Asked when a turn ends without a tool call while budget is left. The string
   * is sent as the next user turn of the same session; null ends the session.
   * Not asked, and the session ends, when no tool was called since the last
   * continuation, after a refused turn (Messages), or after a result that is
   * not a success (claude-cli).
   */
  continueWith?: (remaining: number) => string | null;
  /** Optional LLM client for Messages-compatible providers. */
  client?: { createMessage: (params: import("./llm-client").CreateMessageParams) => Promise<Anthropic.Message> };
}

export interface ToolSessionResult {
  text: string;
  toolCaptures: Record<string, unknown>;
  iterations: number;
}

/**
 * A claude-cli session that was given tools finished without calling any of them.
 * Callers must not treat that as a completed step.
 */
export class ToolSessionNoOpError extends Error {
  constructor() {
    super("claude-cli tool session ended without calling any tools");
    this.name = "ToolSessionNoOpError";
  }
}
