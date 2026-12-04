#!/usr/bin/env bash
# Launch one isolated shoal verification instance:
#   - the bundled bench store (bench/app.ts) as the target app
#   - scripted-llm.mjs as the LLM endpoint (no key, no spend)
#   - `shoal serve` (the dashboard) with its own port and its own empty data dir
# Usage: up.sh [instance]        (default instance: "default")
# Env:   SHOAL_VERIFY_ROOT       (default: <repo>/verify-runs)
# Prints the instance's state file; source it to get URLs, paths and pids.
set -euo pipefail

INST="${1:-default}"
SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$SKILL_DIR/../../.." && pwd)"
ROOT="${SHOAL_VERIFY_ROOT:-$REPO/verify-runs}"
DIR="$ROOT/$INST"
WS="$DIR/ws"
EVIDENCE="$DIR/evidence"
STATE="$DIR/state.env"

die() { echo "up: $*" >&2; exit 1; }

[[ "$INST" =~ ^[A-Za-z0-9_-]+$ ]] || die "instance name must be letters, digits, - or _ (got '$INST')"
# shoal serve answers 500 for /api/runs/<id>/report when its working directory
# path has a dot-directory in it (Express sendFile's dotfile guard), so the
# Report tab never enables. Refuse such a root rather than verify against it.
[[ "$DIR/" != */.* ]] || die "SHOAL_VERIFY_ROOT must not pass through a dot-directory ($DIR); see SKILL.md Gotchas"

if [[ -f "$STATE" ]]; then
  # shellcheck disable=SC1090
  source "$STATE"
  for pg in "${BENCH_PGID:-}" "${LLM_PGID:-}" "${SERVE_PGID:-}"; do
    if [[ -n "$pg" ]] && kill -0 -- "-$pg" 2>/dev/null; then
      die "instance '$INST' is already running (state: $STATE). Drive it, or run down.sh $INST first."
    fi
  done
  rm -f "$STATE"
fi

[[ -d "$REPO/node_modules" ]] || die "node_modules missing: run 'npm ci' in $REPO"
# Always rebuild (well under a second): verifying a UI change against a stale bundle proves nothing.
(cd "$REPO" && npm run build:web >/dev/null) || die "npm run build:web failed"

free_port() { node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
BENCH_PORT="$(free_port)"
LLM_PORT="$(free_port)"
SERVE_PORT="$(free_port)"
while [[ "$LLM_PORT" == "$BENCH_PORT" ]]; do LLM_PORT="$(free_port)"; done
while [[ "$SERVE_PORT" == "$BENCH_PORT" || "$SERVE_PORT" == "$LLM_PORT" ]]; do SERVE_PORT="$(free_port)"; done

rm -rf "$WS"
mkdir -p "$WS" "$EVIDENCE" "$DIR/proc"

TARGET_URL="http://127.0.0.1:$BENCH_PORT"
LLM_URL="http://127.0.0.1:$LLM_PORT/v1"
DASHBOARD_URL="http://127.0.0.1:$SERVE_PORT"

# The workspace .env overrides the inherited environment (shoal loads it with
# override). Trackers are blanked so a verification run never files a real issue.
cat > "$WS/.env" <<EOF
LLM_PROVIDER=scripted
LLM_BASE_URL=$LLM_URL
LLM_API_KEY=scripted
LLM_MODEL=scripted-1
BASE_URL=$TARGET_URL
TARGET=none
MAX_EXPLORERS=0
MAX_BROWSERS=1
SHOAL_TRACE=0
SHOAL_MODE=safe
ISSUE_TRACKERS=
GITHUB_TOKEN=
GITHUB_REPO=
PORT=$SERVE_PORT
SHOAL_HOST=127.0.0.1
EOF
chmod 600 "$WS/.env"

# Each process gets its own session (setsid) so down.sh can kill exactly the
# group it started — including the run.ts / Chromium children shoal serve spawns.
start() { # name, cwd, cmd...
  local name="$1" cwd="$2"; shift 2
  (cd "$cwd" && exec setsid "$@" >"$DIR/proc/$name.log" 2>&1 < /dev/null) &
  echo $!
}

BENCH_PGID="$(start bench "$REPO" node --import tsx -e "import { createBenchApp } from './bench/app.ts'; createBenchApp().listen($BENCH_PORT, '127.0.0.1', () => console.log('bench ready'))")"
LLM_PGID="$(start llm "$REPO" node "$SKILL_DIR/scripts/scripted-llm.mjs" --port "$LLM_PORT" --log "$EVIDENCE/llm-requests.jsonl")"
SERVE_PGID="$(start serve "$WS" node "$REPO/bin/shoal.js" serve)"

cat > "$STATE" <<EOF
INST=$INST
REPO=$REPO
DIR=$DIR
WS=$WS
EVIDENCE=$EVIDENCE
TARGET_URL=$TARGET_URL
LLM_URL=$LLM_URL
DASHBOARD_URL=$DASHBOARD_URL
BENCH_PORT=$BENCH_PORT
LLM_PORT=$LLM_PORT
SERVE_PORT=$SERVE_PORT
BENCH_PGID=$BENCH_PGID
LLM_PGID=$LLM_PGID
SERVE_PGID=$SERVE_PGID
EOF

wait_for() { # label, check-cmd...
  local label="$1"; shift
  for _ in $(seq 1 120); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  echo "up: $label not ready after 60s; last log lines:" >&2
  tail -20 "$DIR/proc/$label.log" >&2 || true
  "$SKILL_DIR/scripts/down.sh" "$INST" >&2 || true
  exit 1
}

wait_for bench curl -sf "$TARGET_URL/"
wait_for llm curl -sf "http://127.0.0.1:$LLM_PORT/health"
# Ready = the API answers with JSON and the built bundle is served, not just an open port.
wait_for serve bash -c "curl -sf '$DASHBOARD_URL/api/runs' | grep -q '^\[' && curl -sf '$DASHBOARD_URL/' | grep -q 'id=\"root\"'"

echo "up: instance '$INST' ready"
echo "  dashboard  $DASHBOARD_URL"
echo "  target     $TARGET_URL   (bench store)"
echo "  llm        $LLM_URL   (scripted)"
echo "  workspace  $WS"
echo "  evidence   $EVIDENCE"
echo "  state      $STATE"
