#!/usr/bin/env bash
# Tear down one verification instance started by up.sh.
# Kills only the process groups up.sh recorded (never by name), then deletes the
# workspace. Evidence ($DIR/evidence) is kept; the last line prints where it is.
# Usage: down.sh [instance]      (default instance: "default")
set -uo pipefail

INST="${1:-default}"
SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$SKILL_DIR/../../.." && pwd)"
ROOT="${SHOAL_VERIFY_ROOT:-$REPO/verify-runs}"
DIR="$ROOT/$INST"
STATE="$DIR/state.env"

if [[ ! -f "$STATE" ]]; then
  echo "down: no state for instance '$INST' at $STATE — nothing to stop"
  exit 0
fi
# shellcheck disable=SC1090
source "$STATE"

for pg in "${SERVE_PGID:-}" "${LLM_PGID:-}" "${BENCH_PGID:-}"; do
  [[ -n "$pg" ]] || continue
  kill -TERM -- "-$pg" 2>/dev/null || true
done
# shoal serve forwards SIGTERM to an in-flight run and SIGKILLs it after 4s.
for _ in $(seq 1 20); do
  alive=0
  for pg in "${SERVE_PGID:-}" "${LLM_PGID:-}" "${BENCH_PGID:-}"; do
    [[ -n "$pg" ]] && kill -0 -- "-$pg" 2>/dev/null && alive=1
  done
  [[ $alive == 0 ]] && break
  sleep 0.5
done
for pg in "${SERVE_PGID:-}" "${LLM_PGID:-}" "${BENCH_PGID:-}"; do
  [[ -n "$pg" ]] && kill -KILL -- "-$pg" 2>/dev/null || true
done

# Keep the process logs with the evidence; they explain a failed launch.
mkdir -p "$EVIDENCE"
[[ -d "$DIR/proc" ]] && cp -r "$DIR/proc" "$EVIDENCE/proc-logs" 2>/dev/null
rm -rf "$WS" "$DIR/proc" "$STATE"

echo "down: instance '$INST' stopped; workspace removed"
echo "down: evidence kept at $EVIDENCE"
