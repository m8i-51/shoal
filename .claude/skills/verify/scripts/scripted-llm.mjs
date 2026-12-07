#!/usr/bin/env node
// Deterministic stand-in for an OpenAI-compatible LLM endpoint.
//
// shoal reaches every provider through one boundary (framework/llm-client.ts);
// with LLM_BASE_URL set it speaks plain Chat Completions to whatever answers.
// This server answers it with a fixed script per pipeline stage, so a whole run
// (discovery -> roster -> browser agent -> triage -> report) executes shoal's
// real code against a real target app with no API key and no spend.
//
// It is NOT a model: findings it files are canned, except that the browser
// agent's finding quotes the first line of page text shoal actually read from
// the target. That quote is how a run proves the target -> agent path worked.
//
// Usage: scripted-llm.mjs --port <n|0> --log <requests.jsonl>
// Prints "scripted-llm ready http://127.0.0.1:<port>/v1" once listening.
// Every request is appended to the log as {stage, turn, tools, reply}.
import http from "node:http";
import fs from "node:fs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), all[i + 1]]);
    return acc;
  }, []),
);
const port = Number(args.port ?? 0);
const logPath = args.log;

const CONTRACTS = [
  {
    traits: "skims, mashes Next, wants the main action fast",
    behavioralRules: {
      discovery: "Scans the first screen only and clicks the biggest button.",
      comprehension: "Skips body copy; reads only headings and button labels.",
      helpSeeking: "Never opens help; gives up instead.",
      exploration: "At most two screen changes it was not asked to make.",
    },
    knowledgeBoundary: { doesNotKnow: ["what admin pages exist"], mayInferFrom: ["visible labels"] },
    stateRules: {
      confusionIncreasesWhen: ["a button does nothing visible"],
      confusionDecreasesWhen: ["a page says what it is for"],
    },
    abandonment: ["two clicks with no visible result"],
    information: "first-run",
  },
  {
    traits: "reads every word, double-checks totals",
    behavioralRules: {
      discovery: "Visits every link in the nav once.",
      comprehension: "Reads every step and every label before acting.",
      helpSeeking: "Looks for a help page before guessing.",
      exploration: "Follows each link to its end.",
    },
    knowledgeBoundary: { doesNotKnow: ["internal APIs"], mayInferFrom: ["page text", "help page"] },
    stateRules: {
      confusionIncreasesWhen: ["numbers disagree between pages"],
      confusionDecreasesWhen: ["totals match"],
    },
    abandonment: ["data looks wrong twice"],
    information: "informed",
  },
];

function toolNames(body) {
  return (body.tools ?? []).map((t) => t.function?.name ?? t.name);
}

function turnOf(body) {
  return (body.messages ?? []).filter((m) => m.role === "assistant").length;
}

function lastToolText(body) {
  const tools = (body.messages ?? []).filter((m) => m.role === "tool");
  const last = tools[tools.length - 1];
  return typeof last?.content === "string" ? last.content : "";
}

function allToolText(body) {
  return (body.messages ?? [])
    .filter((m) => m.role === "tool")
    .map((m) => (typeof m.content === "string" ? m.content : ""))
    .join("\n");
}

function systemText(body) {
  const sys = (body.messages ?? []).find((m) => m.role === "system");
  return typeof sys?.content === "string" ? sys.content : "";
}

function stageOf(names, body) {
  const has = (n) => names.includes(n);
  if (names.length === 0) {
    const sys = systemText(body);
    if (/persona seed/i.test(sys)) return "persona-from-seed";
    if (/QA expert/i.test(sys)) return "org-design";
    if (/diary|story|narrat/i.test(sys)) return "diary";
    return "text";
  }
  if (has("output_spec")) return "product-discovery";
  if (has("output_scenarios")) return "scenario-design";
  if (has("add_agent")) return "persona-designer";
  if (has("create_issue")) return "triage";
  if (has("save_account")) return "account-manager";
  if (has("report_regression") || has("mark_verified")) return "regression";
  if (has("post_feedback") && (has("navigate") || has("view_screen"))) return "browser-agent";
  if (has("post_feedback")) return "api-explorer";
  if (has("record_verdicts")) return "bench-judge";
  return "unknown";
}

// A sentence the target actually served (first line of 4+ words), for the finding to quote.
function firstPageLine(text) {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => !/^[[\]{}<>=-]/.test(l) && !/untrusted|BEGIN|END/i.test(l));
  const sentence = lines.find((l) => l.split(/\s+/).length >= 4) ?? lines.find((l) => l.length > 3);
  return (sentence ?? "(no page text)").slice(0, 120);
}

function call(name, input) {
  return { name, input };
}

// Returns { calls: [{name,input}], text } for this stage and turn.
function script(stage, turn, names, body) {
  const has = (n) => names.includes(n);
  switch (stage) {
    case "product-discovery":
      if (turn === 0) return { calls: [call("navigate_and_read", { path: "/" })] };
      return {
        calls: [
          call("output_spec", {
            appName: "Scripted discovery",
            appDescription: `Scripted spec. Top page begins: ${firstPageLine(lastToolText(body))}`,
            targetUsers: "shoppers and store admins",
            features: "- /: landing\n- /items: item list\n- /cart: cart\n- /admin: admin",
            designContext: "plain HTML, no framework",
            uiFeatures: "Home: buy button",
            loginPath: "",
            appGoals: ["A shopper can find an item and add it to the cart"],
            confidence: "low",
            sources: ["/ (top page)"],
            productEdge: { sharpEdges: [], tradeoffs: [] },
          }),
        ],
      };
    case "scenario-design":
      return {
        calls: [
          call("output_scenarios", {
            scenarios: [
              {
                title: "Shopper finds an item",
                context: "A first-time shopper on the home page.",
                goal: "Open the item list.",
                constraints: "In a hurry.",
                channel: "browser",
              },
            ],
          }),
        ],
      };
    case "persona-designer": {
      if (turn === 0 && has("get_agents")) return { calls: [call("get_agents", {})] };
      // Hire only when the roster read back holds no active agent; a later run reuses the roster.
      const roster = allToolText(body);
      const hasActive = /"status"\s*:\s*"active"/.test(roster);
      if (turn <= 1 && !hasActive) {
        return {
          calls: [
            call("add_agent", {
              name: "Rin Scripted",
              role: "hurried first-time shopper",
              accountRole: "user",
              persona: "Wants to buy one thing quickly and leave.",
              contract: CONTRACTS[0],
            }),
            call("add_agent", {
              name: "Ode Scripted",
              role: "careful shopper who checks every total",
              accountRole: "user",
              persona: "Reads everything before clicking.",
              contract: CONTRACTS[1],
            }),
          ],
        };
      }
      return { text: "Roster is ready." };
    }
    case "browser-agent": {
      const read = has("read_page_text") ? "read_page_text" : "view_screen";
      if (turn === 0) return { calls: [call("navigate", { path: "/" })] };
      if (turn === 1) return { calls: [call(read, {})] };
      if (turn === 2) {
        const quote = firstPageLine(lastToolText(body));
        return {
          calls: [
            call("post_feedback", {
              title: "[scripted] Home page first line check",
              body: `Scripted browser agent read the home page. First line of page text: "${quote}". Steps: open /, read the page.`,
              category: "ux",
            }),
          ],
        };
      }
      if (turn === 3 && has("post_outcome")) {
        return { calls: [call("post_outcome", { achieved: true, reason: "Scripted agent reached the home page." })] };
      }
      return { text: "Done exploring." };
    }
    case "api-explorer":
      if (turn === 0) {
        return {
          calls: [call("post_feedback", { title: "[scripted] API explorer note", body: "Scripted API explorer.", category: "ux" })],
        };
      }
      return { text: "Done." };
    case "triage": {
      if (turn === 0) return { calls: [call("get_all_findings", {})] };
      if (turn === 1) {
        const ids = [...new Set([...allToolText(body).matchAll(/"id"\s*:\s*"([^"]+)"/g)].map((m) => m[1]))];
        if (ids.length === 0) return { text: "No findings to file." };
        return {
          calls: [
            call("create_issue", {
              title: "[scripted] Home page first line check",
              body: "Merged by the scripted triage stage.",
              category: "ux",
              severity: "minor",
              merged_finding_ids: ids,
            }),
          ],
        };
      }
      return { text: "Triage complete." };
    }
    case "bench-judge": {
      // `npm run bench` grades a run's findings (bench/judge.ts). Give every
      // finding a verdict and count none as a seeded bug: this proves the
      // judge path, not a grade.
      const user = (body.messages ?? []).find((m) => m.role === "user");
      const count = Number((typeof user?.content === "string" ? user.content : "").match(/\[Findings: (\d+)\]/)?.[1] ?? 0);
      const verdicts = Array.from({ length: count }, (_, i) => ({ finding: `F${i + 1}`, labels: [], reason: "Scripted judge: no grade." }));
      return { calls: [call("record_verdicts", { verdicts })] };
    }
    case "account-manager":
      return { calls: [call("done", {})] };
    case "regression":
      return { text: "No regressions checked." };
    case "persona-from-seed": {
      // Name carries the seed's last word so a journey can find its own persona among earlier ones.
      const user = (body.messages ?? []).find((m) => m.role === "user");
      const seed = (typeof user?.content === "string" ? user.content : "").match(/^Seed: (.*)$/m)?.[1] ?? "";
      return {
        text: JSON.stringify({
          name: `Seeded ${seed.split(/\s+/).pop() || "Scripted"}`,
          role: "shopper built from a seed",
          accountRole: "user",
          persona: "Generated by the scripted LLM from a dashboard seed.",
          lenses: ["first-time use"],
          contract: CONTRACTS[0],
        }),
      };
    }
    case "org-design":
      return {
        text: "## App type classification\nconsumer\n\n## User types for this app\nShoppers.\n\n## Agent types to recruit\n- hurried shopper\n- careful shopper",
      };
    case "diary":
      return { text: "# Scripted diary\n\nThe scripted agent opened the home page, read it, and filed one note." };
    default:
      return { text: "Done." };
  }
}

let seq = 0;
function completion(body, reply) {
  seq += 1;
  const toolCalls = (reply.calls ?? []).map((c, i) => ({
    id: `call_${seq}_${i}`,
    type: "function",
    function: { name: c.name, arguments: JSON.stringify(c.input) },
  }));
  return {
    id: `chatcmpl-scripted-${seq}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: body.model ?? "scripted",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: reply.text ?? null,
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: toolCalls.length ? "tool_calls" : "stop",
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  };
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, requests: seq }));
    return;
  }
  if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: `scripted-llm: no route ${req.method} ${req.url}` } }));
    return;
  }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "invalid JSON" } }));
      return;
    }
    const names = toolNames(body);
    const stage = stageOf(names, body);
    const turn = turnOf(body);
    const reply = script(stage, turn, names, body);
    const out = completion(body, reply);
    if (logPath) {
      fs.appendFileSync(
        logPath,
        JSON.stringify({ at: new Date().toISOString(), stage, turn, tools: names, reply }) + "\n",
      );
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(out));
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`scripted-llm ready http://127.0.0.1:${server.address().port}/v1`);
});
