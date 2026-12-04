#!/usr/bin/env bash
# Read-only: is this verification instance worth driving?
# Checks that each process up.sh started is alive, that each port is held by
# that process group (not someone else's server), that the dashboard serves the
# bundle built from this checkout, and that the workspace .env still points the
# LLM at the scripted endpoint with trackers blanked.
# Usage: doctor.sh [instance]    Exit 0 = healthy, 1 = something is off.
set -uo pipefail

INST="${1:-default}"
SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$SKILL_DIR/../../.." && pwd)"
ROOT="${SHOAL_VERIFY_ROOT:-$REPO/verify-runs}"
STATE="$ROOT/$INST/state.env"

bad=0
ok()   { printf '  ok    %-14s %s\n' "$1" "$2"; }
fail() { printf '  FAIL  %-14s %s\n' "$1" "$2"; bad=1; }

if [[ ! -f "$STATE" ]]; then
  echo "doctor: no instance '$INST' (no $STATE). Start one with up.sh $INST"
  exit 1
fi
# shellcheck disable=SC1090
source "$STATE"
echo "doctor: instance '$INST' ($STATE)"

port_owner_pgid() {
  local pid
  if command -v lsof >/dev/null; then
    pid="$(lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -1)"
  else
    pid="$(fuser -n tcp "$1" 2>/dev/null | awk '{print $1}')"
  fi
  [[ -n "$pid" ]] && ps -o pgid= -p "$pid" | tr -d ' '
}

for svc in bench:BENCH llm:LLM serve:SERVE; do
  name="${svc%%:*}"; key="${svc##*:}"
  pg_var="${key}_PGID"; port_var="${key}_PORT"
  pg="${!pg_var}"; port="${!port_var}"
  if ! kill -0 -- "-$pg" 2>/dev/null; then fail "$name" "process group $pg is gone"; continue; fi
  owner="$(port_owner_pgid "$port")"
  if [[ "$owner" == "$pg" ]]; then ok "$name" "pgid $pg listens on :$port"
  elif [[ -z "$owner" ]]; then fail "$name" "nothing listens on :$port"
  else fail "$name" ":$port is held by pgid $owner, not ours ($pg)"; fi
done

if curl -sf "$TARGET_URL/" | grep -q "bench store"; then ok target "bench store answers at $TARGET_URL"
else fail target "$TARGET_URL did not return the bench store"; fi

if curl -sf "${LLM_URL%/v1}/health" | grep -q '"ok":true'; then ok llm "scripted endpoint answers at $LLM_URL"
else fail llm "scripted endpoint not answering"; fi

runs="$(curl -sf "$DASHBOARD_URL/api/runs")"
if [[ "$runs" == \[* ]]; then ok api "/api/runs answers ($(node -e 'console.log(JSON.parse(process.argv[1]).length)' "$runs") runs)"
else fail api "/api/runs did not return a JSON array"; fi

want="$(grep -o 'assets/index-[^"]*\.js' "$REPO/web/dist/index.html" | head -1)"
if curl -sf "$DASHBOARD_URL/" | grep -q "$want"; then ok bundle "serves $want from this checkout's web/dist"
else fail bundle "dashboard does not serve $want (stale build? run npm run build:web, then down/up)"; fi

envf="$WS/.env"
if grep -q "^LLM_BASE_URL=$LLM_URL$" "$envf" && grep -q '^ISSUE_TRACKERS=$' "$envf" && grep -q '^GITHUB_TOKEN=$' "$envf"; then
  ok env "workspace .env: scripted LLM, trackers blanked"
else
  fail env "workspace .env was changed: LLM or trackers no longer isolated ($envf)"
fi

running="$(ls "$WS"/logs/running_*.json 2>/dev/null | wc -l)"
ok runs "$running run(s) in progress in this workspace"

exit $bad
