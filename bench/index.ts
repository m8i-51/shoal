/**
 * shoal-bench — shoal の検出力ベンチマーク。
 *
 * バグを仕込んだサンプルアプリ（bench/app.ts, bench/forms-app.ts）を起動し、
 * 通常の run を実行して findings を正解ラベルと突合した検出率を出す。
 *
 * Usage:
 *   npm run bench                         # store variant (default)
 *   BENCH_VARIANT=forms npm run bench     # forms variant
 *   BENCH_RECORD=1 npm run bench          # append score to bench/scores.json
 *   BENCH_WORKDIR=logs/bench/warm npm run bench  # reuse one working directory across runs
 *   BENCH_JUDGE=0 npm run bench           # score with keywords only (no judge call)
 *   BENCH_RUNS=5 npm run bench            # five runs, each on a fresh app; mean, range, per-bug counts
 */
import { loadShoalEnv } from "../framework/load-env";
loadShoalEnv({ quiet: process.env.NODE_ENV === "test" });
import { spawn } from "child_process";
import * as fs from "fs";
import type { Server } from "http";
import * as path from "path";
import { fileURLToPath } from "url";
import { loadLabels, loadRunFindings, formatBenchResult, recordBenchScore, type BenchLabel } from "./score";
import { formatJudgeDetails, isJudgeEnabled, judgeFindings, resolveJudgeModel, scoreRun } from "./judge";
import { formatRepeatSummary, resolveBenchRuns, scoreEntryFromRepeats, summarizeRepeats, type RunScore } from "./repeat";
import { labelsPathForVariant, resolveBenchVariant, type BenchVariant } from "./variants";
import { createLLMClient } from "../framework/llm-client";
import { ENV_PRELOADED_VAR } from "../framework/load-env";
import { getBudgetState } from "../framework/budget";
import { formatCostUSD } from "../framework/cost";
import * as log from "../framework/log";

const benchDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.join(benchDir, "..");

/**
 * The model a recorded score should be attributed to.
 *
 * `bench` used to read `ANTHROPIC_MODEL` / `OPENAI_MODEL` / `SHOAL_MODEL` —
 * none of which shoal itself ever sets; the real variable is `LLM_MODEL`
 * (`LLM_PROVIDER` selects the provider). That mismatch meant `BENCH_RECORD=1`
 * always recorded "unknown", so a score in `bench/scores.json` could not be
 * told apart from any other run. `run.ts` runs as a separate child process,
 * but `createLLMClient()` is a pure function of the same env vars this
 * process already has (and inherits into the child), so calling it here
 * reproduces exactly what the child will resolve to, without touching the
 * network — provider client construction is lazy in every provider's SDK.
 */
export function resolveBenchModelLabel(): string {
  const { provider, defaultModel } = createLLMClient();
  return `${provider}/${defaultModel}`;
}

/**
 * The environment the bench hands to `run.ts`.
 *
 * `SHOAL_MODE` defaults to `full`: the target is the seeded app this process
 * just started on localhost, and the default `safe` mode blocks the very
 * clicks some seeded bugs need (a row Delete with no confirmation cannot be
 * observed if the Delete click never happens). Set `SHOAL_MODE` explicitly to
 * measure another mode.
 *
 * `SHOAL_ENV_PRELOADED=1` stops the run from reading .env again. This process
 * already loaded it; a second load (with override) would restore the .env
 * `BASE_URL` and tracker tokens this function replaces, and the run would
 * explore the operator's real app and file real issues.
 */
export function benchChildEnv(runId: string, baseUrl: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...env,
    SHOAL_RUN_ID: runId,
    BASE_URL: baseUrl,
    MAX_EXPLORERS: "0",
    MAX_BROWSERS: env.MAX_BROWSERS ?? "3",
    REFRESH_SPEC: "1",
    SHOAL_MODE: env.SHOAL_MODE ?? "full",
    SHOAL_TRACE: env.SHOAL_TRACE ?? "0",
    ISSUE_TRACKERS: "",
    GITHUB_TOKEN: "",
    GITHUB_REPO: "",
    [ENV_PRELOADED_VAR]: "1",
  };
}

/**
 * The directory the run works in. shoal keeps state in its working directory
 * (agents.json, coverage/, product-specs/, shoal.config.ts, personas), and a
 * run that starts from an earlier run's agents and coverage scores
 * differently: in practice a store run's personas were reused on the forms
 * app, and "Returning visit" wording matched labels by keyword alone. So each
 * bench run gets a fresh directory by default, and the score measures one
 * run. Set `BENCH_WORKDIR` to reuse a directory and measure what carrying
 * state over does.
 */
export function resolveBenchWorkdir(
  variantId: string,
  runId: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  const override = env.BENCH_WORKDIR?.trim();
  if (override) return path.resolve(cwd, override);
  return path.join(cwd, "logs", "bench", `${variantId}_${runId}`);
}

function runShoal(runId: string, baseUrl: string, workdir: string): Promise<number> {
  const tsxBin = path.join(packageRoot, "node_modules", ".bin", "tsx");
  const bin = fs.existsSync(tsxBin) ? tsxBin : "tsx";
  return new Promise((resolve) => {
    const child = spawn(bin, [path.join(packageRoot, "run.ts")], {
      cwd: workdir,
      stdio: "inherit",
      env: benchChildEnv(runId, baseUrl),
    });
    child.on("exit", (code) => resolve(code ?? 0));
  });
}

/** Start a fresh copy of the seeded app; each run gets its own, so one run's edits cannot reach the next. */
function startApp(variant: BenchVariant, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = variant.createApp().listen(port, () => resolve(server));
    server.once("error", reject);
  });
}

function stopApp(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

interface JudgeSetup {
  label: string;
  judge: NonNullable<Parameters<typeof scoreRun>[2]>;
}

function setUpJudge(): JudgeSetup | null {
  if (!isJudgeEnabled()) return null;
  const { client, provider } = createLLMClient();
  const model = resolveJudgeModel();
  return { label: `${provider}/${model}`, judge: (f, l) => judgeFindings(f, l, { client, model }) };
}

async function runOnce(
  variant: BenchVariant,
  port: number,
  labels: BenchLabel[],
  judge: JudgeSetup | null,
  ordinal: string,
): Promise<RunScore> {
  const baseUrl = `http://localhost:${port}`;
  const server = await startApp(variant, port);
  log.info(`[bench] ${variant.id} app${ordinal} → ${baseUrl}`);

  const runId = `run_${Date.now()}`;
  const workdir = resolveBenchWorkdir(variant.id, runId);
  fs.mkdirSync(workdir, { recursive: true });
  log.info(
    process.env.BENCH_WORKDIR?.trim()
      ? `[bench] working directory: ${workdir} (BENCH_WORKDIR: state from earlier runs there is reused)`
      : `[bench] working directory: ${workdir} (fresh: no agents, coverage or config from earlier runs)`,
  );
  try {
    await runShoal(runId, baseUrl, workdir);
  } finally {
    await stopApp(server);
  }

  const findings = loadRunFindings(runId, workdir);
  if (judge) log.info(`[bench] judging ${findings.length} finding(s) with ${judge.label}`);
  const budget = getBudgetState();
  const spentBefore = budget.spentUSD;
  const scored = await scoreRun(findings, labels, judge?.judge);
  const result = scored.primary;
  const scorer = scored.scorer === "judge" ? `judge:${judge!.label}` : "keyword";

  if (scored.judgeError) {
    log.warn(
      `[bench] the judge (${judge!.label}) could not score this run, so the keyword score below counts: ${scored.judgeError}. ` +
        "Set BENCH_JUDGE_MODEL to a model this provider serves, or BENCH_JUDGE=0 to skip the judge.",
    );
  }
  const judgeCost = budget.sawUnpricedCall
    ? "cost unknown: no price for this model"
    : `~${formatCostUSD(budget.spentUSD - spentBefore)}`;
  const scorerText = scored.scorer === "judge"
    ? `judge (${judge!.label}, ${judgeCost})`
    : judge ? "keyword (judge unavailable)" : "keyword (BENCH_JUDGE=0)";
  log.info(`\n${[formatBenchResult(result, variant.id, scorerText), ...formatJudgeDetails(scored)].join("\n")}\n`);

  const outDir = path.join(process.cwd(), "logs");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `bench_${variant.id}_${runId}.json`);
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      { runId, variant: variant.id, workdir, scorer, ...result, keyword: scored.keyword, judgeError: scored.judgeError },
      null,
      2,
    ),
    "utf-8",
  );
  log.info(`[bench] result saved: ${outPath}`);
  return { runId, scorer, result, keyword: scored.keyword };
}

async function main() {
  const variant = resolveBenchVariant();
  const port = parseInt(process.env.BENCH_PORT ?? String(variant.defaultPort), 10);
  const repeats = resolveBenchRuns();
  const labels = loadLabels(labelsPathForVariant(variant));
  const judge = setUpJudge();

  const runs: RunScore[] = [];
  for (let i = 0; i < repeats; i++) {
    runs.push(await runOnce(variant, port, labels, judge, repeats > 1 ? ` (run ${i + 1}/${repeats})` : ""));
  }

  const summary = summarizeRepeats(runs, labels);
  if (repeats > 1) {
    log.info(`\n${formatRepeatSummary(summary, runs, variant.id)}\n`);
    const outPath = path.join(process.cwd(), "logs", `bench_${variant.id}_summary_${runs[0].runId}.json`);
    fs.writeFileSync(outPath, JSON.stringify({ variant: variant.id, ...summary, runIds: runs.map((r) => r.runId) }, null, 2), "utf-8");
    log.info(`[bench] summary saved: ${outPath}`);
  }

  if (process.env.BENCH_RECORD === "1") {
    const base = {
      variant: variant.id,
      model: resolveBenchModelLabel(),
      runDate: new Date().toISOString().slice(0, 10),
      config: `MAX_BROWSERS=${process.env.MAX_BROWSERS ?? "3"}, SHOAL_MODE=${process.env.SHOAL_MODE ?? "full"}`,
    };
    const [only] = runs;
    recordBenchScore(
      repeats > 1
        ? scoreEntryFromRepeats(summary, base)
        : {
            ...base,
            detectionRate: Math.round(only.result.detectionRate * 100),
            totalFindings: only.result.totalFindings,
            precision: only.result.precision,
            unmatchedFindings: only.result.unmatchedFindings,
            scorer: only.scorer,
            ...(only.scorer !== "keyword" ? { keywordDetectionRate: Math.round(only.keyword.detectionRate * 100) } : {}),
          },
    );
    log.info("[bench] score appended to bench/scores.json");
  }

  const min = parseInt(process.env.SHOAL_BENCH_MIN ?? "", 10);
  const rate = Math.round(summary.meanDetection * 100);
  if (Number.isFinite(min) && rate < min) {
    const what = repeats > 1 ? `mean detection rate over ${repeats} runs` : "detection rate";
    log.error(`[bench] ${what} ${rate}% (${summary.scorers.map((s) => s.scorer).join(", ")}) is below SHOAL_BENCH_MIN=${min}`);
    process.exitCode = 1;
  }
}

// Guarded so this file can be imported (e.g. to unit-test resolveBenchModelLabel)
// without spinning up the seeded app and spawning a full shoal run.
if (process.env.NODE_ENV !== "test") {
  main().catch((e) => {
    log.error(e);
    process.exit(1);
  });
}
