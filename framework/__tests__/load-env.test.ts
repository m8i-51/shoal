import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ENV_PRELOADED_VAR, isEnvPreloaded, loadShoalEnv, resolveEnvPath, stripEmptyAwsCredentials } from "../load-env";

const ENV_KEYS = [
  "SHOAL_ENV_FILE",
  "SHOAL_ENV_PRELOADED",
  "LLM_PROVIDER",
  "ANTHROPIC_API_KEY",
  "LLM_API_KEY",
  "OPENAI_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "FOO",
  "BAZ",
  "CUSTOM_ONLY",
] as const;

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

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "shoal-env-"));
}

describe("resolveEnvPath", () => {
  it("cwd の .env をデフォルトにする", () => {
    expect(resolveEnvPath({ cwd: "/proj" })).toBe(path.join("/proj", ".env"));
  });

  it("envFile オプションを優先する", () => {
    process.env.SHOAL_ENV_FILE = "/ignored.env";
    expect(resolveEnvPath({ cwd: "/proj", envFile: "nested/.env" })).toBe("/proj/nested/.env");
  });

  it("SHOAL_ENV_FILE があればそれを使う", () => {
    process.env.SHOAL_ENV_FILE = "custom.env";
    expect(resolveEnvPath({ cwd: "/proj" })).toBe("/proj/custom.env");
  });
});

describe("stripEmptyAwsCredentials", () => {
  it("空文字と空白のみの AWS キーを削除する", () => {
    const env: NodeJS.ProcessEnv = {
      AWS_ACCESS_KEY_ID: "",
      AWS_SECRET_ACCESS_KEY: "  ",
      AWS_SESSION_TOKEN: "keep-me",
    };
    expect(stripEmptyAwsCredentials(env)).toEqual(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]);
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.AWS_SESSION_TOKEN).toBe("keep-me");
  });
});

describe("loadShoalEnv", () => {
  it("ファイルがなければ loaded=false で注入 0", () => {
    const cwd = tempDir();
    const result = loadShoalEnv({ cwd, quiet: true });
    expect(result.loaded).toBe(false);
    expect(result.injected).toBe(0);
    expect(result.path).toBe(path.join(cwd, ".env"));
  });

  it(".env を読み、注入件数を返す", () => {
    const cwd = tempDir();
    fs.writeFileSync(path.join(cwd, ".env"), "FOO=bar\nBAZ=qux\n");
    const result = loadShoalEnv({ cwd, quiet: true });
    expect(result.loaded).toBe(true);
    expect(result.injected).toBe(2);
    expect(process.env.FOO).toBe("bar");
    expect(process.env.BAZ).toBe("qux");
  });

  it("空の AWS キーを読み込んだら削除して strippedAwsKeys に載せる", () => {
    const cwd = tempDir();
    fs.writeFileSync(path.join(cwd, ".env"), "AWS_ACCESS_KEY_ID=\nAWS_SECRET_ACCESS_KEY=\nFOO=1\n");
    const result = loadShoalEnv({ cwd, quiet: true });
    expect(result.loaded).toBe(true);
    expect(result.strippedAwsKeys).toEqual(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]);
    expect(process.env.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(process.env.FOO).toBe("1");
  });

  it("空の AWS キーは既存の環境変数を上書きしない", () => {
    process.env.AWS_ACCESS_KEY_ID = "AKIAexisting";
    const cwd = tempDir();
    fs.writeFileSync(path.join(cwd, ".env"), "AWS_ACCESS_KEY_ID=\nFOO=1\n");
    loadShoalEnv({ cwd, quiet: true });
    expect(process.env.AWS_ACCESS_KEY_ID).toBe("AKIAexisting");
  });

  it("SHOAL_ENV_FILE で別パスの .env を読む", () => {
    const cwd = tempDir();
    const custom = path.join(cwd, "nested.env");
    fs.writeFileSync(custom, "CUSTOM_ONLY=yes\n");
    process.env.SHOAL_ENV_FILE = custom;
    const result = loadShoalEnv({ cwd, quiet: true });
    expect(result.loaded).toBe(true);
    expect(result.path).toBe(custom);
    expect(process.env.CUSTOM_ONLY).toBe("yes");
  });

  it("読んだパスと件数を logger に出す", () => {
    const cwd = tempDir();
    fs.writeFileSync(path.join(cwd, ".env"), "FOO=1\n");
    const lines: string[] = [];
    loadShoalEnv({ cwd, logger: (m) => lines.push(m) });
    expect(lines.some((l) => l.includes("working directory:") && l.includes(cwd))).toBe(true);
    expect(lines.some((l) => l.includes("loaded") && l.includes(".env") && l.includes("1 variable"))).toBe(true);
  });

  it(".env が無いときは読めなかった旨と hint を出す", () => {
    const cwd = tempDir();
    const lines: string[] = [];
    loadShoalEnv({ cwd, logger: (m) => lines.push(m) });
    expect(lines.some((l) => l.includes("no .env found"))).toBe(true);
    expect(lines.some((l) => l.includes("--dir") && l.includes("--env-file"))).toBe(true);
  });
});

describe("SHOAL_ENV_PRELOADED", () => {
  it("フラグがなければ .env の値が既存の環境変数を上書きする（子プロセスが親の設定を失う原因）", () => {
    process.env.FOO = "from-parent";
    const cwd = tempDir();
    fs.writeFileSync(path.join(cwd, ".env"), "FOO=from-file\n");
    const result = loadShoalEnv({ cwd, quiet: true });
    expect(result.preloaded).toBe(false);
    expect(process.env.FOO).toBe("from-file");
  });

  it("=1 なら .env を読まず、親が渡した値を保つ", () => {
    process.env[ENV_PRELOADED_VAR] = "1";
    process.env.FOO = "from-parent";
    const cwd = tempDir();
    fs.writeFileSync(path.join(cwd, ".env"), "FOO=from-file\nBAZ=from-file\n");
    const result = loadShoalEnv({ cwd, quiet: true });
    expect(result).toMatchObject({ preloaded: true, loaded: false, injected: 0 });
    expect(process.env.FOO).toBe("from-parent");
    expect(process.env.BAZ).toBeUndefined();
  });

  it("読まなかった理由をログに出し、「.env が無い」とは言わない", () => {
    process.env[ENV_PRELOADED_VAR] = "1";
    const cwd = tempDir();
    const lines: string[] = [];
    loadShoalEnv({ cwd, logger: (m) => lines.push(m) });
    expect(lines.some((l) => l.includes(ENV_PRELOADED_VAR) && l.includes("not read again"))).toBe(true);
    expect(lines.some((l) => l.includes("no .env found"))).toBe(false);
  });

  it("読まないときも空の AWS キーは取り除く", () => {
    process.env[ENV_PRELOADED_VAR] = "1";
    process.env.AWS_ACCESS_KEY_ID = "";
    const result = loadShoalEnv({ cwd: tempDir(), quiet: true });
    expect(result.strippedAwsKeys).toEqual(["AWS_ACCESS_KEY_ID"]);
    expect(process.env.AWS_ACCESS_KEY_ID).toBeUndefined();
  });

  it("1 以外の値では有効にならない", () => {
    expect(isEnvPreloaded({})).toBe(false);
    expect(isEnvPreloaded({ SHOAL_ENV_PRELOADED: "0" })).toBe(false);
    expect(isEnvPreloaded({ SHOAL_ENV_PRELOADED: "true" })).toBe(false);
    expect(isEnvPreloaded({ SHOAL_ENV_PRELOADED: " 1 " })).toBe(true);
  });
});
