/**
 * Where a run's log stands on the run detail page.
 * - live: this server is running it, so the page streams it and offers Cancel.
 * - finished: the run is over and the server has its log.
 */
export type RunLogPhase = "loading" | "live" | "finished";

/** Reads one `GET /api/runs/:runId/log` answer. */
export async function readRunLog(res: Response): Promise<{ phase: Exclude<RunLogPhase, "loading">; lines: string[] }> {
  const data: { lines?: string[]; done?: boolean } = await res.json();
  return {
    phase: data.done ? "finished" : "live",
    lines: Array.isArray(data.lines) ? data.lines : [],
  };
}
