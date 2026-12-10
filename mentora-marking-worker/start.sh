#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$SCRIPT_DIR/../mentora-ingestion-agent/.env"

if [ -f "$ENV_FILE" ]; then
  set -a
  source "$ENV_FILE"
  set +a
fi

export NO_PROXY="${NO_PROXY:+${NO_PROXY},}localhost,127.0.0.1,caimex.econetai.co.zw"
export no_proxy="$NO_PROXY"
export CAIMEX_MODEL="${CAIMEX_MODEL_WORKER:-qwen3.5-122b}"
export PORT="${ENGINE_PORT:-8788}"
export MARKING_ENGINE_URL="http://127.0.0.1:$PORT"
export WORKER_CONCURRENCY="${WORKER_CONCURRENCY:-10}"
export SUBPART_CONCURRENCY="${SUBPART_CONCURRENCY:-8}"
export ENABLE_FULL_WASM_TICKS="1"

DENO_BIN="${DENO_BIN:-$HOME/.deno/bin/deno}"
if ! command -v "$DENO_BIN" >/dev/null 2>&1; then
  DENO_BIN="$(command -v deno)"
fi

echo "[MarkingWorker] Starting internal marking engine on $MARKING_ENGINE_URL (model=$CAIMEX_MODEL)..."
"$DENO_BIN" run --no-check --allow-net --allow-env --allow-read "$SCRIPT_DIR/../Mentora/supabase/functions/tutor-chat/index.ts" &
ENGINE_PID=$!
trap 'kill $ENGINE_PID 2>/dev/null || true' EXIT

sleep 2
echo "[MarkingWorker] Starting Supabase marking_jobs queue poller (concurrency=$WORKER_CONCURRENCY)..."
exec "$DENO_BIN" run --no-check --allow-net --allow-env --allow-read "$SCRIPT_DIR/worker.ts"
