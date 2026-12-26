#!/bin/sh
set -eu

export TINTENFISCH_MCP_HOST="${TINTENFISCH_MCP_HOST:-0.0.0.0}"
export TINTENFISCH_MCP_PORT="${TINTENFISCH_MCP_PORT:-4175}"
export TINTENFISCH_MCP_KEEP_ALIVE=1

node /app/mcp/server.mjs --server &
MCP_PID=$!

nginx -g "daemon off;" &
NGINX_PID=$!

cleanup() {
  kill "$MCP_PID" "$NGINX_PID" 2>/dev/null || true
  wait "$MCP_PID" "$NGINX_PID" 2>/dev/null || true
}

trap cleanup INT TERM

while kill -0 "$MCP_PID" 2>/dev/null && kill -0 "$NGINX_PID" 2>/dev/null; do
  sleep 1
done

cleanup
exit 1
