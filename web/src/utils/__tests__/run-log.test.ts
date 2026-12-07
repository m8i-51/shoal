import { describe, it, expect } from "vitest";
import { readRunLog } from "../run-log";

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("readRunLog", () => {
  it("streams a run the server is still running", async () => {
    expect(await readRunLog(answer(200, { lines: ["[explorer] Mapper start"], done: false, exitCode: null })))
      .toEqual({ phase: "live", lines: ["[explorer] Mapper start"] });
  });

  it("shows a finished run's log as finished", async () => {
    expect(await readRunLog(answer(200, { lines: ["a", "b"], done: true, exitCode: 0 })))
      .toEqual({ phase: "finished", lines: ["a", "b"] });
  });

  // A run started from the CLI writes no logs/log_<runId>.txt, so the server
  // answers 404. That run is over: there is nothing to stream or cancel.
  it("treats a run with no log as over, not live", async () => {
    expect(await readRunLog(answer(404, { error: "no log found" })))
      .toEqual({ phase: "missing", lines: [] });
  });
});
