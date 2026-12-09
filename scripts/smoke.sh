#!/usr/bin/env bash
set -euo pipefail

if [ ! -f .dev.vars ]; then
  OWNER_SECRET=$(openssl rand -hex 16)
  CLAUDE_TOKEN=$(openssl rand -hex 16)
  CHATGPT_TOKEN=$(openssl rand -hex 16)
  GEMINI_TOKEN=$(openssl rand -hex 16)
  cat > .dev.vars <<EOF
OWNER_SECRET=$OWNER_SECRET
CLAUDE_TOKEN=$CLAUDE_TOKEN
CHATGPT_TOKEN=$CHATGPT_TOKEN
GEMINI_TOKEN=$GEMINI_TOKEN
ALLOWED_ORIGINS=
EOF
fi

# shellcheck disable=SC1091
set -a
source .dev.vars
set +a

npx wrangler d1 migrations apply memvault-db --local

PORT=8787
npx wrangler dev --local --port "$PORT" >/tmp/memvault-smoke.log 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT

READY=0
for _ in $(seq 1 30); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/unknown"; then
    READY=1
    break
  fi
  sleep 1
done

if [ "$READY" -ne 1 ]; then
  echo "wrangler dev did not start in time"
  exit 1
fi

BASE="http://127.0.0.1:$PORT"

# 1. No token gives 401
CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/mcp" -d '{}')
[ "$CODE" -eq 401 ]

# 2. initialize with CLAUDE_TOKEN gives 200
INIT_CODE=$(curl -s -o /tmp/init.json -w "%{http_code}" -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $CLAUDE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}')
[ "$INIT_CODE" -eq 200 ]

# 3. tools/list lists 3 tools
TOOLS_JSON=$(curl -s -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $CLAUDE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
echo "$TOOLS_JSON" | grep -q "get_context"
echo "$TOOLS_JSON" | grep -q "propose_memory"
echo "$TOOLS_JSON" | grep -q "search_archive"

# 4. OWNER_SECRET on /mcp gives 401
CODE_OWNER_MCP=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $OWNER_SECRET" \
  -d '{}')
[ "$CODE_OWNER_MCP" -eq 401 ]

# 5. CLAUDE_TOKEN on /api/pending gives 401
CODE_AI_API=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/pending" \
  -H "Authorization: Bearer $CLAUDE_TOKEN")
[ "$CODE_AI_API" -eq 401 ]

# 6. Core fact added via /api/facts appears in get_context
ADD_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/api/facts" \
  -H "Authorization: Bearer $OWNER_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"pack_id":"core","content":"Smoke test core fact"}')
[ "$ADD_CODE" -eq 201 ]

CTX_JSON=$(curl -s -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $CLAUDE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_context","arguments":{}}}')
echo "$CTX_JSON" | grep -q "Smoke test core fact"

echo "Local smoke test passed!"
