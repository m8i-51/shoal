/**
 * The runs `shoal serve` and `shoal mcp` start: the env the server builds must
 * survive run.ts's own `loadShoalEnv()`, which loads .env with override.
 *
 * Each test plays both processes in this one: the server loads the operator's
 * .env at startup, builds the child env, and then the child env becomes
 * `process.env` and loads .env again, as run.ts does on import. Nothing is
 * mocked, so the real .env file and dotenv are in the loop.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as http from "http";
import type { AddressInfo } from "net";
import * as os from "os";
import * as path from "path";
import { ENV_PRELOADED_VAR, loadShoalEnv } from "../../framework/load-env";
import { createLLMClient } from "../../framework/llm-client";
import { CALLER_LLM_PROVIDER, runChildEnv } from "../runner";
import { verifyRunChildEnv } from "../mcp";
import type { Finding } from "../../framework/types";

// Keys from the shell running vitest that would change what these tests see.
const CLEARED_KEYS = [
  "SHOAL_ENV_FILE",
  ENV_PRELOADED_VAR,
  "LLM_PROVIDER",
  "LLM_BASE_URL",
  "LLM_API_KEY",
  "LLM_MODEL",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "BASE_URL",
  "SHOAL_MODE",
  "MAX_BROWSERS",
  "MAX_EXPLORERS",
];

let original: NodeJS.ProcessEnv;
const closers: Array<() => Promise<void>> = [];

function replaceProcessEnv(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) delete process.env[key];
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) process.env[key] = value;
  }
}

beforeEach(() => {
  original = { ...process.env };
  for (const key of CLEARED_KEYS) delete process.env[key];
});

afterEach(async () => {
  replaceProcessEnv(original);
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** The operator's working directory, with their .env. */
function operatorWorkspace(dotenv: string): string {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "shoal-child-env-"));
  closers.push(async () => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, ".env"), dotenv);
  return cwd;
}

/** `shoal serve` / `shoal mcp` startup: load .env into the server's process.env. */
function startServer(cwd: string): void {
  loadShoalEnv({ cwd, quiet: true });
}

/** run.ts startup: the child env becomes process.env, then .env is loaded as run.ts does. */
function startChild(childEnv: NodeJS.ProcessEnv, cwd: string): NodeJS.ProcessEnv {
  replaceProcessEnv(childEnv);
  loadShoalEnv({ cwd, quiet: true });
  return { ...process.env };
}

/** The caller's LLM endpoint: an OpenAI-compatible server that records each request's Authorization header. */
async function callerLlmEndpoint(): Promise<{ url: string; authorizations: Array<string | undefined> }> {
  const authorizations: Array<string | undefined> = [];
  const server = http.createServer((req, res) => {
    authorizations.push(req.headers.authorization);
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion",
          created: 0,
          model: "caller-model",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, authorizations };
}

/** One LLM call from the child, through the client run.ts would build from its environment. */
async function childLlmCall(): Promise<string> {
  const { client, provider } = createLLMClient();
  await client.createMessage({ model: "", max_tokens: 16, system: "s", tools: [], messages: [{ role: "user", content: "hi" }] });
  return provider;
}

describe("ダッシュボード / start_run の run（runChildEnv）", () => {
  it("llmBaseUrl 指定時、運営者の .env の OPENAI_API_KEY が子プロセスで戻らない", () => {
    const cwd = operatorWorkspace("OPENAI_API_KEY=operator-secret\n");
    startServer(cwd);
    expect(process.env.OPENAI_API_KEY).toBe("operator-secret");

    const childEnv = runChildEnv("run_1", {
      llmBaseUrl: "https://caller.example.com/v1",
      llmApiKey: "caller-key",
    });
    const child = startChild(childEnv, cwd);

    expect(child.OPENAI_API_KEY).toBeUndefined();
    expect(child.LLM_API_KEY).toBe("caller-key");
    expect(child.LLM_BASE_URL).toBe("https://caller.example.com/v1");
  });

  it("フラグが無ければ子プロセスの .env 再読み込みで運営者のキーが戻る（上のテストが防いでいる経路）", () => {
    const cwd = operatorWorkspace("OPENAI_API_KEY=operator-secret\n");
    startServer(cwd);

    const childEnv = runChildEnv("run_1", {
      llmBaseUrl: "https://caller.example.com/v1",
      llmApiKey: "caller-key",
    });
    delete childEnv[ENV_PRELOADED_VAR];
    const child = startChild(childEnv, cwd);

    expect(child.OPENAI_API_KEY).toBe("operator-secret");
  });

  it("子プロセスの LLM リクエストは呼び出し側の URL に、呼び出し側のキーだけを付けて届く", async () => {
    const cwd = operatorWorkspace("LLM_PROVIDER=openai\nLLM_API_KEY=operator-secret\nOPENAI_API_KEY=operator-secret\n");
    startServer(cwd);
    const caller = await callerLlmEndpoint();

    startChild(runChildEnv("run_1", { llmBaseUrl: caller.url, llmApiKey: "caller-key" }), cwd);
    const provider = await childLlmCall();

    expect(provider).toBe(CALLER_LLM_PROVIDER);
    expect(caller.authorizations).toEqual(["Bearer caller-key"]);
  });

  it("フラグが無ければ、運営者の LLM_API_KEY が呼び出し側の URL に Bearer トークンとして送られる（上のテストが防いでいる漏洩）", async () => {
    const cwd = operatorWorkspace("LLM_PROVIDER=openai\nLLM_API_KEY=operator-secret\n");
    startServer(cwd);
    const caller = await callerLlmEndpoint();

    const childEnv = runChildEnv("run_1", { llmBaseUrl: caller.url, llmApiKey: "caller-key" });
    delete childEnv[ENV_PRELOADED_VAR];
    startChild(childEnv, cwd);
    await childLlmCall();

    expect(caller.authorizations).toEqual(["Bearer operator-secret"]);
  });

  it(".env の LLM_PROVIDER / LLM_BASE_URL / LLM_API_KEY が呼び出し側の LLM 設定を上書きしない", () => {
    const cwd = operatorWorkspace(
      "LLM_PROVIDER=openai\nLLM_BASE_URL=https://operator-llm.example.com/v1\nLLM_API_KEY=operator-secret\n",
    );
    startServer(cwd);

    const childEnv = runChildEnv("run_1", {
      llmBaseUrl: "https://caller.example.com/v1",
      llmApiKey: "caller-key",
    });
    const child = startChild(childEnv, cwd);

    expect(child.LLM_PROVIDER).toBe(CALLER_LLM_PROVIDER);
    expect(child.LLM_BASE_URL).toBe("https://caller.example.com/v1");
    expect(child.LLM_API_KEY).toBe("caller-key");
  });

  it("ダッシュボードで選んだ BASE_URL / SHOAL_MODE / MAX_BROWSERS / MAX_EXPLORERS を .env が上書きしない", () => {
    const cwd = operatorWorkspace(
      "BASE_URL=https://operator-app.example.com\nSHOAL_MODE=full\nMAX_BROWSERS=6\nMAX_EXPLORERS=4\n",
    );
    startServer(cwd);

    const childEnv = runChildEnv("run_1", {
      baseUrl: "http://localhost:5173",
      mode: "safe",
      maxBrowsers: 1,
      maxExplorers: 0,
    });
    const child = startChild(childEnv, cwd);

    expect(child.BASE_URL).toBe("http://localhost:5173");
    expect(child.SHOAL_MODE).toBe("safe");
    expect(child.MAX_BROWSERS).toBe("1");
    expect(child.MAX_EXPLORERS).toBe("0");
  });

  it("呼び出し側が指定しない値は、サーバーが起動時に読んだ .env の値が子プロセスに届く", () => {
    const cwd = operatorWorkspace("BASE_URL=https://operator-app.example.com\nSHOAL_MODE=full\nOPENAI_API_KEY=operator-secret\n");
    startServer(cwd);

    const child = startChild(runChildEnv("run_1", {}), cwd);

    expect(child.BASE_URL).toBe("https://operator-app.example.com");
    expect(child.SHOAL_MODE).toBe("full");
    // llmBaseUrl を指定しない run は運営者自身の LLM を使う
    expect(child.OPENAI_API_KEY).toBe("operator-secret");
  });
});

describe("verify_fix の run（verifyRunChildEnv）", () => {
  const finding: Finding = {
    id: "f1",
    runId: "run_0",
    agentId: "a1",
    agentName: "Alice",
    role: "tester",
    title: "Login broken",
    body: "The login button does nothing",
    category: "bug",
    timestamp: "2026-07-01T00:00:00.000Z",
  };

  it("指定した baseUrl を .env の BASE_URL が上書きしない", () => {
    const cwd = operatorWorkspace("BASE_URL=https://operator-app.example.com\n");
    startServer(cwd);

    const child = startChild(verifyRunChildEnv("run_1", finding, "https://fix-preview.example.com"), cwd);

    expect(child.BASE_URL).toBe("https://fix-preview.example.com");
    expect(child.SHOAL_RUN_ID).toBe("run_1");
    expect(JSON.parse(child.SHOAL_VERIFY_FINDING ?? "{}")).toMatchObject({ id: "f1", title: "Login broken" });
  });

  it("baseUrl を省略すれば、サーバーが起動時に読んだ .env の BASE_URL を使う", () => {
    const cwd = operatorWorkspace("BASE_URL=https://operator-app.example.com\n");
    startServer(cwd);

    const child = startChild(verifyRunChildEnv("run_1", finding), cwd);

    expect(child.BASE_URL).toBe("https://operator-app.example.com");
  });
});
