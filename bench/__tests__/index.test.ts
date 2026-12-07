import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { benchChildEnv, resolveBenchModelLabel, resolveBenchWorkdir } from "../index";
import { loadShoalEnv } from "../../framework/load-env";

const ENV_KEYS = ["LLM_PROVIDER", "LLM_MODEL", "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "OPENAI_MODEL", "SHOAL_MODEL"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("resolveBenchModelLabel", () => {
  it("既定（LLM_PROVIDER 未設定）は anthropic とその既定モデルを返す", () => {
    expect(resolveBenchModelLabel()).toBe("anthropic/claude-haiku-5-5");
  });

  it("LLM_MODEL を設定すればそれを反映する — ANTHROPIC_MODEL / OPENAI_MODEL / SHOAL_MODEL は存在しない変数なので無視されるべき", () => {
    process.env.LLM_MODEL = "claude-opus-4-7";
    // shoal はこれらの変数を一切読まない。bench が誤って読んでいた過去のバグの再発防止。
    process.env.ANTHROPIC_MODEL = "should-be-ignored";
    process.env.OPENAI_MODEL = "should-be-ignored";
    process.env.SHOAL_MODEL = "should-be-ignored";
    expect(resolveBenchModelLabel()).toBe("anthropic/claude-opus-4-7");
  });

  it("LLM_PROVIDER=bedrock ならプロバイダ名とモデルの両方が反映される", () => {
    process.env.LLM_PROVIDER = "bedrock";
    expect(resolveBenchModelLabel()).toBe("bedrock/anthropic.claude-haiku-5-5");
  });

  it("常に 'unknown' ではない具体的な値を返す（過去の回帰の再発防止）", () => {
    expect(resolveBenchModelLabel()).not.toContain("unknown");
  });
});

describe("benchChildEnv", () => {
  it("SHOAL_MODE 未指定なら full で走らせる — safe だと仕込んだ Delete のクリックがブロックされて検出できない", () => {
    const env = benchChildEnv("run_1", "http://localhost:4319", {});
    expect(env.SHOAL_MODE).toBe("full");
  });

  it("SHOAL_MODE を明示すればそれを尊重する", () => {
    const env = benchChildEnv("run_1", "http://localhost:4319", { SHOAL_MODE: "safe" });
    expect(env.SHOAL_MODE).toBe("safe");
  });

  it("子に .env を読み直させない（SHOAL_ENV_PRELOADED=1）", () => {
    expect(benchChildEnv("run_1", "http://localhost:4319", {}).SHOAL_ENV_PRELOADED).toBe("1");
    expect(benchChildEnv("run_1", "http://localhost:4319", { SHOAL_ENV_PRELOADED: "0" }).SHOAL_ENV_PRELOADED).toBe("1");
  });

  it("run ID・URL を渡し、外部トラッカーへの投稿は無効にする", () => {
    const env = benchChildEnv("run_1", "http://localhost:4319", { GITHUB_TOKEN: "secret", GITHUB_REPO: "o/r" });
    expect(env.SHOAL_RUN_ID).toBe("run_1");
    expect(env.BASE_URL).toBe("http://localhost:4319");
    expect(env.ISSUE_TRACKERS).toBe("");
    expect(env.GITHUB_TOKEN).toBe("");
    expect(env.GITHUB_REPO).toBe("");
  });
});

describe("benchChildEnv と .env の読み直し", () => {
  let envBefore: NodeJS.ProcessEnv;

  beforeEach(() => {
    envBefore = { ...process.env };
  });

  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in envBefore)) delete process.env[k];
    Object.assign(process.env, envBefore);
  });

  it("子が起動時に .env を読んでも、ベンチのアプリ URL と空のトラッカー設定が残る", () => {
    // The operator's .env points at their real app and enables GitHub issues.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shoal-bench-env-"));
    fs.writeFileSync(path.join(dir, ".env"), "BASE_URL=http://my-real-app\nGITHUB_TOKEN=ghp_real\nGITHUB_REPO=me/app\n");
    const parentEnv = { GITHUB_TOKEN: "ghp_real", GITHUB_REPO: "me/app", BASE_URL: "http://my-real-app" };

    // What run.ts does at import, with the environment the bench hands it.
    Object.assign(process.env, benchChildEnv("run_1", "http://localhost:4319", parentEnv));
    delete process.env.SHOAL_ENV_FILE;
    loadShoalEnv({ cwd: dir, quiet: true });

    expect(process.env.BASE_URL).toBe("http://localhost:4319");
    expect(process.env.GITHUB_TOKEN).toBe("");
    expect(process.env.GITHUB_REPO).toBe("");
  });
});

describe("resolveBenchWorkdir", () => {
  it("既定では run ごとに新しいディレクトリを logs/bench の下に作る", () => {
    expect(resolveBenchWorkdir("store", "run_1", {}, "/proj")).toBe("/proj/logs/bench/store_run_1");
    expect(resolveBenchWorkdir("forms", "run_2", {}, "/proj")).toBe("/proj/logs/bench/forms_run_2");
  });

  it("BENCH_WORKDIR を指定すれば、そのディレクトリを使い回す（状態の持ち越しを測るとき）", () => {
    expect(resolveBenchWorkdir("store", "run_1", { BENCH_WORKDIR: "logs/bench/warm" }, "/proj")).toBe("/proj/logs/bench/warm");
    expect(resolveBenchWorkdir("store", "run_1", { BENCH_WORKDIR: "/abs/dir" }, "/proj")).toBe("/abs/dir");
  });

  it("空白だけの BENCH_WORKDIR は指定なしとして扱う", () => {
    expect(resolveBenchWorkdir("store", "run_1", { BENCH_WORKDIR: "  " }, "/proj")).toBe("/proj/logs/bench/store_run_1");
  });
});
