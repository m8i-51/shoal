#!/usr/bin/env node
// Run one journey against a live instance started by up.sh, recording evidence.
//
// Usage: node .claude/skills/verify/scripts/journey.mjs <journey> [--inst default] [--headed]
//   <journey> is a file in .claude/skills/verify/journeys/ (with or without .mjs) or a path.
//
// A journey is an ES module: `export default async function (ctx) { ... }` with
//   ctx.page            Playwright page (viewport 1280x900, dashboard language pinned to English)
//   ctx.state           the instance's state.env as an object (DASHBOARD_URL, TARGET_URL, WS, ...)
//   ctx.step(label, fn) run fn; one transcript line per step; a throw fails the journey
//   ctx.shot(name)      full-page screenshot -> <evidence>/<NN>-<name>.png
//   ctx.api(method, path, body?)  JSON call to the dashboard API; returns { status, body }
//   ctx.sh(cmd, {cwd})  run a shell command (default cwd: the workspace); output saved as evidence
//   ctx.save(name, data) write a text/JSON evidence file
//   ctx.check(cond, msg) throw unless cond
// Evidence lands in <EVIDENCE>/<journey>-<timestamp>/: transcript.jsonl, screenshots,
// console.jsonl (browser console errors, page errors, failed requests), result.json.
// Exit 0 when every step passed; 1 otherwise. The last line prints the evidence dir.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(skillDir, "../../..");
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const journeyArg = argv.find((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1] === "--inst"));
if (!journeyArg) {
  console.error("usage: journey.mjs <journey> [--inst name] [--headed]");
  process.exit(2);
}
const inst = flag("inst") ?? "default";
const root = process.env.SHOAL_VERIFY_ROOT ?? path.join(repo, "verify-runs");
const stateFile = path.join(root, inst, "state.env");
if (!fs.existsSync(stateFile)) {
  console.error(`journey: no instance '${inst}' (${stateFile}). Run up.sh ${inst} first.`);
  process.exit(2);
}
const state = Object.fromEntries(
  fs
    .readFileSync(stateFile, "utf8")
    .split("\n")
    .filter((l) => l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);

const candidates = [
  journeyArg,
  path.join(skillDir, "journeys", journeyArg),
  path.join(skillDir, "journeys", `${journeyArg}.mjs`),
];
const journeyPath = candidates.map((p) => path.resolve(p)).find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
if (!journeyPath) {
  console.error(`journey: not found: ${journeyArg}`);
  process.exit(2);
}
const journeyName = path.basename(journeyPath, ".mjs");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.join(state.EVIDENCE, `${journeyName}-${stamp}`);
fs.mkdirSync(outDir, { recursive: true });

const transcript = fs.createWriteStream(path.join(outDir, "transcript.jsonl"));
const consoleLog = fs.createWriteStream(path.join(outDir, "console.jsonl"));
const record = (stream, obj) => stream.write(JSON.stringify({ at: new Date().toISOString(), ...obj }) + "\n");

// The dashboard allows 120 API requests per minute per client (server/index.ts rateLimit).
// A journey's page loads, 5 s polling and ctx.api calls use up to ~60, so back-to-back
// journeys can hit 429. Start each one with headroom instead of failing halfway.
{
  const res = await fetch(`${state.DASHBOARD_URL}/api/schedule`);
  const remaining = Number(res.headers.get("x-ratelimit-remaining"));
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  if (remaining < 70 && Number.isFinite(reset)) {
    const ms = Math.max(0, reset * 1000 - Date.now()) + 500;
    console.log(`  wait  ${Math.ceil(ms / 1000)}s for the dashboard rate-limit window (${remaining} requests left)`);
    await new Promise((r) => setTimeout(r, ms));
  }
}

let shotSeq = 0;
let rateLimited = 0;
const browser = await chromium.launch({ headless: !argv.includes("--headed") });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
// Runs in every frame, including the sandboxed report iframe where localStorage throws.
await context.addInitScript(() => {
  try {
    globalThis.localStorage.setItem("shoal-lang", "en");
  } catch {
    /* sandboxed frame: no storage, nothing to pin */
  }
});
const page = await context.newPage();
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") record(consoleLog, { kind: m.type(), text: m.text(), url: page.url() });
});
page.on("pageerror", (e) => record(consoleLog, { kind: "pageerror", text: String(e) }));
page.on("requestfailed", (r) => record(consoleLog, { kind: "requestfailed", url: r.url(), error: r.failure()?.errorText }));
// Names the resource behind each "Failed to load resource" console line.
page.on("response", (r) => {
  if (r.status() === 429) rateLimited += 1;
  if (r.status() >= 400) record(consoleLog, { kind: `http${r.status()}`, url: r.url(), method: r.request().method() });
});

const ctx = {
  page,
  state,
  outDir,
  async shot(name) {
    shotSeq += 1;
    const file = path.join(outDir, `${String(shotSeq).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    record(transcript, { shot: path.basename(file) });
    return file;
  },
  async api(method, apiPath, body) {
    const res = await fetch(`${state.DASHBOARD_URL}${apiPath}`, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* keep text */
    }
    if (res.status === 429) rateLimited += 1;
    record(transcript, { api: `${method} ${apiPath}`, status: res.status });
    return { status: res.status, body: parsed };
  },
  sh(cmd, opts = {}) {
    const cwd = opts.cwd ?? state.WS;
    let out;
    let code = 0;
    try {
      out = execSync(cmd, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: opts.timeout ?? 300_000 });
    } catch (e) {
      out = `${e.stdout ?? ""}${e.stderr ?? ""}`;
      code = e.status ?? 1;
    }
    const name = (opts.name ?? cmd).replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 40);
    fs.writeFileSync(path.join(outDir, `sh-${name}.txt`), `$ ${cmd}\n(cwd ${cwd}, exit ${code})\n\n${out}`);
    record(transcript, { sh: cmd, cwd, exit: code });
    return { code, out };
  },
  save(name, data) {
    fs.writeFileSync(path.join(outDir, name), typeof data === "string" ? data : JSON.stringify(data, null, 2));
    record(transcript, { saved: name });
  },
  check(cond, msg) {
    if (!cond) throw new Error(`check failed: ${msg}`);
  },
  async step(label, fn) {
    const t0 = Date.now();
    try {
      const value = await fn();
      record(transcript, { step: label, ok: true, ms: Date.now() - t0 });
      console.log(`  ok    ${label}`);
      return value;
    } catch (e) {
      record(transcript, { step: label, ok: false, ms: Date.now() - t0, error: String(e?.message ?? e) });
      console.log(`  FAIL  ${label}\n        ${String(e?.message ?? e).split("\n")[0]}`);
      throw e;
    }
  },
};

console.log(`journey ${journeyName} on instance '${inst}' (${state.DASHBOARD_URL})`);
let ok = false;
let error = null;
try {
  const mod = await import(pathToFileURL(journeyPath).href);
  await mod.default(ctx);
  ok = true;
} catch (e) {
  error = String(e?.stack ?? e);
  try {
    await page.screenshot({ path: path.join(outDir, "FAILED.png"), fullPage: true });
  } catch {
    /* page may be gone */
  }
} finally {
  fs.writeFileSync(path.join(outDir, "result.json"), JSON.stringify({ journey: journeyName, inst, ok, error, rateLimited }, null, 2));
  transcript.end();
  consoleLog.end();
  await browser.close();
}
if (rateLimited > 0) {
  console.log(`  note  ${rateLimited} request(s) got 429 from the dashboard rate limit; a failure may be pacing, not the app`);
}
console.log(`${ok ? "PASS" : "FAIL"} ${journeyName} — evidence: ${outDir}`);
process.exit(ok ? 0 : 1);
