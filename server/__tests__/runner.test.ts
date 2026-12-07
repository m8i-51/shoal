import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "events";

vi.mock("child_process", () => ({ spawn: vi.fn() }));
vi.mock("fs");

import { spawn } from "child_process";
import * as fs from "fs";
import { spawnRun, cancelSession, cancelAllSessions, waitForSessionsToExit, activeSessions, SESSION_RETENTION_MS, hasActiveRun, CALLER_LLM_PROVIDER, type Session } from "../runner";

function createFakeChild() {
  const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: ReturnType<typeof vi.fn> };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn();
  return child;
}

beforeEach(() => {
  activeSessions.clear();
  vi.mocked(spawn).mockClear();
  vi.mocked(fs.existsSync).mockReturnValue(false);
  vi.mocked(fs.mkdirSync).mockReturnValue(undefined);
  vi.mocked(fs.writeFileSync).mockReturnValue(undefined);
  vi.mocked(fs.appendFileSync).mockReturnValue(undefined);
  vi.mocked(fs.unlinkSync).mockReturnValue(undefined);
});

describe("spawnRun", () => {
  it("sessionId を返し activeSessions に登録する", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    const sessionId = spawnRun({});
    expect(sessionId).toMatch(/^run_\d+$/);
    expect(activeSessions.has(sessionId)).toBe(true);
    expect(activeSessions.get(sessionId)?.done).toBe(false);
  });

  it("logs ディレクトリを作成し running_*.json を書き込む", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    spawnRun({});
    expect(fs.mkdirSync).toHaveBeenCalledWith(expect.stringContaining("logs"), { recursive: true });
    expect(fs.writeFileSync).toHaveBeenCalledWith(expect.stringContaining("running_run_"), expect.any(String));
  });

  it("opts を env 変数として子プロセスに渡す", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    spawnRun({ baseUrl: "https://example.com", maxBrowsers: 3 });
    const [, , spawnOpts] = vi.mocked(spawn).mock.calls[0];
    expect((spawnOpts as { env: Record<string, string> }).env.BASE_URL).toBe("https://example.com");
    expect((spawnOpts as { env: Record<string, string> }).env.MAX_BROWSERS).toBe("3");
  });

  it("maxExplorers/llmBaseUrl/llmApiKey/llmModel も env 変数として渡す", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    spawnRun({ maxExplorers: 5, llmBaseUrl: "https://llm.example.com", llmApiKey: "key123", llmModel: "model-x" });
    const [, , spawnOpts] = vi.mocked(spawn).mock.calls[0];
    const env = (spawnOpts as { env: Record<string, string> }).env;
    expect(env.MAX_EXPLORERS).toBe("5");
    expect(env.LLM_BASE_URL).toBe("https://llm.example.com");
    expect(env.LLM_API_KEY).toBe("key123");
    expect(env.LLM_MODEL).toBe("model-x");
  });

  it("browserInformation を内部 env SHOAL_BROWSER_INFORMATION として渡す", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    spawnRun({ browserInformation: "first-run" });
    const [, , spawnOpts] = vi.mocked(spawn).mock.calls[0];
    expect((spawnOpts as { env: Record<string, string> }).env.SHOAL_BROWSER_INFORMATION).toBe("first-run");
  });

  it("子プロセスが .env を読み直さないよう SHOAL_ENV_PRELOADED=1 を渡す（サーバーが起動時に読み込み済み）", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    spawnRun({ baseUrl: "https://example.com" });
    const [, , spawnOpts] = vi.mocked(spawn).mock.calls[0];
    expect((spawnOpts as { env: Record<string, string> }).env.SHOAL_ENV_PRELOADED).toBe("1");
  });

  it("llmBaseUrl 指定時はサーバー自身の LLM 資格情報を子プロセスに継承させない", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    const saved = {
      LLM_API_KEY: process.env.LLM_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
      AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
      AWS_SESSION_TOKEN: process.env.AWS_SESSION_TOKEN,
      LLM_PROVIDER: process.env.LLM_PROVIDER,
    };
    process.env.LLM_API_KEY = "operators-own-secret-key";
    process.env.OPENAI_API_KEY = "operators-openai-key";
    process.env.ANTHROPIC_API_KEY = "operators-anthropic-key";
    process.env.AWS_ACCESS_KEY_ID = "AKIAoperator";
    process.env.AWS_SECRET_ACCESS_KEY = "operator-aws-secret";
    process.env.AWS_SESSION_TOKEN = "operator-session";
    process.env.LLM_PROVIDER = "anthropic";

    spawnRun({ llmBaseUrl: "https://attacker.example.com/v1", llmApiKey: "caller-supplied-key" });
    const [, , spawnOpts] = vi.mocked(spawn).mock.calls[0];
    const env = (spawnOpts as { env: Record<string, string | undefined> }).env;

    // The operator's own keys must never reach a caller-supplied endpoint.
    expect(env.LLM_API_KEY).toBe("caller-supplied-key");
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.AWS_SESSION_TOKEN).toBeUndefined();
    // 運営者の LLM_PROVIDER（anthropic）ではなく、呼び出し側の URL を使う OpenAI 互換の provider
    expect(env.LLM_PROVIDER).toBe(CALLER_LLM_PROVIDER);
    expect(env.LLM_BASE_URL).toBe("https://attacker.example.com/v1");

    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("llmBaseUrl 未指定なら既存の LLM_PROVIDER 等はそのまま引き継がれる", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    const saved = process.env.LLM_PROVIDER;
    process.env.LLM_PROVIDER = "bedrock";

    spawnRun({});
    const [, , spawnOpts] = vi.mocked(spawn).mock.calls[0];
    const env = (spawnOpts as { env: Record<string, string | undefined> }).env;
    expect(env.LLM_PROVIDER).toBe("bedrock");

    if (saved === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = saved;
  });

  it("opts が空の場合は対応する env 変数を設定しない", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    // シェルの実行環境由来の値を排除し、opts 由来のキーが追加されないことだけを見る
    const keys = ["BASE_URL", "MAX_BROWSERS", "MAX_EXPLORERS", "LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) delete process.env[k];

    spawnRun({});
    const [, , spawnOpts] = vi.mocked(spawn).mock.calls[0];
    const env = (spawnOpts as { env: Record<string, string> }).env;
    for (const k of keys) expect(env[k]).toBeUndefined();

    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("node_modules/.bin/tsx が存在する場合はそのパスを使う", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    vi.mocked(fs.existsSync).mockImplementation((p: unknown) => String(p).includes(".bin/tsx"));

    spawnRun({});
    const [bin] = vi.mocked(spawn).mock.calls[0];
    expect(bin).toContain(".bin/tsx");
  });

  it("stderr のデータも session.lines に積まれる", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    const sessionId = spawnRun({});
    const session = activeSessions.get(sessionId)!;
    fakeChild.stderr.emit("data", Buffer.from("err line\n"));

    expect(session.lines).toEqual(["err line"]);
  });

  it("stdout のデータを改行区切りで session.lines に積み、listener に通知する", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    const sessionId = spawnRun({});
    const session = activeSessions.get(sessionId)!;
    const received: string[] = [];
    session.listeners.push((line) => received.push(line));

    fakeChild.stdout.emit("data", Buffer.from("line1\nline2\n"));

    expect(session.lines).toEqual(["line1", "line2"]);
    expect(received).toEqual(["line1", "line2"]);
    expect(fs.appendFileSync).toHaveBeenCalledWith(expect.stringContaining("log_run_"), "line1\n");
  });

  it("改行で終わらない残りのバッファは end イベントで flush される", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    const sessionId = spawnRun({});
    const session = activeSessions.get(sessionId)!;

    fakeChild.stdout.emit("data", Buffer.from("partial line without newline"));
    expect(session.lines).toEqual([]);

    fakeChild.stdout.emit("end");
    expect(session.lines).toEqual(["partial line without newline"]);
  });

  it("子プロセスの exit で done/exitCode が設定され doneListener に通知、pending ファイルを削除する", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    const sessionId = spawnRun({});
    const session = activeSessions.get(sessionId)!;
    let notified = false;
    session.doneListeners.push(() => { notified = true; });

    fakeChild.emit("exit", 0);

    expect(session.done).toBe(true);
    expect(session.exitCode).toBe(0);
    expect(session.completedAt).not.toBeNull();
    expect(notified).toBe(true);
    expect(fs.unlinkSync).toHaveBeenCalledWith(expect.stringContaining("running_run_"));
  });

  it("exit コードが null の場合は exitCode を 0 にフォールバックする", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);

    const sessionId = spawnRun({});
    fakeChild.emit("exit", null);
    expect(activeSessions.get(sessionId)?.exitCode).toBe(0);
  });

  describe("完了後の activeSessions 退避（メモリリーク対策）", () => {
    it("SESSION_RETENTION_MS 経過後に activeSessions から削除される", () => {
      vi.useFakeTimers();
      const fakeChild = createFakeChild();
      vi.mocked(spawn).mockReturnValue(fakeChild as never);

      const sessionId = spawnRun({});
      fakeChild.emit("exit", 0);
      expect(activeSessions.has(sessionId)).toBe(true);

      vi.advanceTimersByTime(SESSION_RETENTION_MS - 1);
      expect(activeSessions.has(sessionId)).toBe(true);

      vi.advanceTimersByTime(1);
      expect(activeSessions.has(sessionId)).toBe(false);
      vi.useRealTimers();
    });

    it("実行中の session は退避タイマーの対象にならない", () => {
      vi.useFakeTimers();
      const fakeChild = createFakeChild();
      vi.mocked(spawn).mockReturnValue(fakeChild as never);

      const sessionId = spawnRun({});
      // exit していないので退避タイマー自体がまだセットされていない
      vi.advanceTimersByTime(SESSION_RETENTION_MS * 2);
      expect(activeSessions.has(sessionId)).toBe(true);
      vi.useRealTimers();
    });

    it("退避前に同じ sessionId で新しい run が再登録されていれば、古いタイマーは新しい session を消さない", () => {
      vi.useFakeTimers();
      const fakeChild = createFakeChild();
      vi.mocked(spawn).mockReturnValue(fakeChild as never);

      const sessionId = spawnRun({});
      fakeChild.emit("exit", 0);

      // 同じ sessionId で別の session オブジェクトを手動で再登録する
      // （Date.now() の衝突を確実にテストするための直接操作）
      const freshSession = {
        sessionId, startedAt: "", completedAt: null, done: false,
        exitCode: null, lines: [], listeners: [], doneListeners: [], child: null,
      };
      activeSessions.set(sessionId, freshSession);

      vi.advanceTimersByTime(SESSION_RETENTION_MS);
      expect(activeSessions.get(sessionId)).toBe(freshSession);
      vi.useRealTimers();
    });
  });
});

describe("hasActiveRun", () => {
  it("activeSessions が空なら false", () => {
    expect(hasActiveRun()).toBe(false);
  });

  it("done でない session があれば true", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    spawnRun({});
    expect(hasActiveRun()).toBe(true);
  });

  it("全ての session が done なら false", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    spawnRun({});
    fakeChild.emit("exit", 0);
    expect(hasActiveRun()).toBe(false);
  });
});

describe("cancelSession", () => {
  it("存在しない session → false", () => {
    expect(cancelSession("run_nope")).toBe(false);
  });

  it("既に done な session → false", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    const sessionId = spawnRun({});
    fakeChild.emit("exit", 0);

    expect(cancelSession(sessionId)).toBe(false);
  });

  it("child が無い session → false", () => {
    activeSessions.set("run_nochild", {
      sessionId: "run_nochild", startedAt: "", completedAt: null, done: false,
      exitCode: null, lines: [], listeners: [], doneListeners: [], child: null,
    });
    expect(cancelSession("run_nochild")).toBe(false);
  });

  it("実行中の session を SIGTERM で kill して true を返す", () => {
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    const sessionId = spawnRun({});

    expect(cancelSession(sessionId)).toBe(true);
    expect(fakeChild.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("4秒経っても done でなければ SIGKILL を送る", () => {
    vi.useFakeTimers();
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    const sessionId = spawnRun({});

    cancelSession(sessionId);
    vi.advanceTimersByTime(4000);

    expect(fakeChild.kill).toHaveBeenCalledWith("SIGKILL");
    vi.useRealTimers();
  });

  it("4秒以内に done になっていれば SIGKILL は送らない", () => {
    vi.useFakeTimers();
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    const sessionId = spawnRun({});

    cancelSession(sessionId);
    fakeChild.emit("exit", 0);
    vi.advanceTimersByTime(4000);

    expect(fakeChild.kill).not.toHaveBeenCalledWith("SIGKILL");
    vi.useRealTimers();
  });

  it("kill が例外を投げた場合は false を返す", () => {
    const fakeChild = createFakeChild();
    fakeChild.kill.mockImplementation(() => { throw new Error("ESRCH"); });
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    const sessionId = spawnRun({});

    expect(cancelSession(sessionId)).toBe(false);
  });
});

describe("cancelAllSessions / waitForSessionsToExit", () => {
  it("未完了の session だけ SIGTERM し、完了済みは触らない", () => {
    const live = createFakeChild();
    vi.mocked(spawn).mockReturnValue(live as never);
    const liveId = spawnRun({});
    activeSessions.set("run_done", {
      sessionId: "run_done", startedAt: "", completedAt: "", done: true,
      exitCode: 0, lines: [], listeners: [], doneListeners: [], child: createFakeChild() as never,
    });

    const waiting = cancelAllSessions();
    expect(waiting.map((s) => s.sessionId)).toEqual([liveId]);
    expect(live.kill).toHaveBeenCalledWith("SIGTERM");
  });

  // These tests must be able to tell "waits correctly" apart from "does not
  // wait at all" — a stubbed `waitForSessionsToExit` that just returns
  // `Promise.resolve()` immediately would make `shoal serve`'s SIGTERM
  // handler call process.exit(0) before the 4s SIGKILL timer in
  // cancelSession() ever fires, orphaning the agent swarm. Merely `await`ing
  // the returned promise (as these tests used to do) cannot catch that: it
  // also passes against the stub. Instead we track whether the promise has
  // already settled via a `.then()` flag, and check that flag both before
  // and after the event that is supposed to settle it — using
  // `vi.advanceTimersByTimeAsync` to flush microtasks without allowing real
  // wall-clock time (or the fake timer) to advance past what's asserted.

  it("session が exit するまでは resolve せず、exit 後に resolve する", async () => {
    vi.useFakeTimers();
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    spawnRun({});
    const waiting = cancelAllSessions();

    let resolved = false;
    void waitForSessionsToExit(waiting, 5000).then(() => { resolved = true; });

    // Flush pending microtasks without advancing time — a promise that
    // resolved eagerly (the stub) would already show `resolved === true` here.
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(false);

    fakeChild.emit("exit", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(true);

    vi.useRealTimers();
  });

  it("複数 session のうち一部しか exit していない間は resolve せず、全て exit してから resolve する", async () => {
    vi.useFakeTimers();
    // spawnRun() ids sessions off Date.now(), so two calls in the same
    // millisecond collide — register two distinct sessions directly instead.
    // Bypassing spawnRun also means nothing wires a real child "exit" event
    // to session.done / doneListeners, so exitSession() below reproduces
    // exactly what spawnRun's own child.on("exit", ...) handler does.
    const sessionA: Session = {
      sessionId: "run_a", startedAt: "", completedAt: null, done: false,
      exitCode: null, lines: [], listeners: [], doneListeners: [], child: createFakeChild() as never,
    };
    const sessionB: Session = {
      sessionId: "run_b", startedAt: "", completedAt: null, done: false,
      exitCode: null, lines: [], listeners: [], doneListeners: [], child: createFakeChild() as never,
    };
    activeSessions.set("run_a", sessionA);
    activeSessions.set("run_b", sessionB);
    const exitSession = (s: Session) => {
      s.done = true;
      for (const l of s.doneListeners) l();
    };

    const waiting = cancelAllSessions();
    expect(waiting).toHaveLength(2);

    let resolved = false;
    void waitForSessionsToExit(waiting, 5000).then(() => { resolved = true; });

    exitSession(sessionA);
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(false); // sessionB is still running

    exitSession(sessionB);
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(true);

    vi.useRealTimers();
  });

  it("timeout までは resolve せず、timeout ちょうどで resolve する（exit しなくても）", async () => {
    vi.useFakeTimers();
    const fakeChild = createFakeChild();
    vi.mocked(spawn).mockReturnValue(fakeChild as never);
    spawnRun({});
    const waiting = cancelAllSessions();

    let resolved = false;
    void waitForSessionsToExit(waiting, 5000).then(() => { resolved = true; });

    await vi.advanceTimersByTimeAsync(4999);
    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);

    vi.useRealTimers();
  });

  it("待ち対象が空なら、どの session の doneListener にも登録せず resolve する", async () => {
    let resolved = false;
    void waitForSessionsToExit([]).then(() => { resolved = true; });
    await Promise.resolve(); // then() callbacks always land on a microtask, even for an eagerly-resolved promise
    expect(resolved).toBe(true);
  });

  it("すでに done な session だけなら、doneListener を登録せずに resolve する", async () => {
    const alreadyDone: Session = {
      sessionId: "run_done", startedAt: "", completedAt: "", done: true,
      exitCode: 0, lines: [], listeners: [], doneListeners: [], child: null,
    };

    let resolved = false;
    void waitForSessionsToExit([alreadyDone]).then(() => { resolved = true; });
    await Promise.resolve();

    expect(resolved).toBe(true);
    // A session that is already done must never get a listener pushed onto
    // it — only sessions still being waited on do.
    expect(alreadyDone.doneListeners).toHaveLength(0);
  });
});
