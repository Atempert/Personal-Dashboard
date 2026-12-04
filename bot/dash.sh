#!/usr/bin/env bash
# Thin client for the dashboard API, meant to be called by the Discord bot.
#   dash.sh GET    todos
#   dash.sh POST   todos '{"title":"Email Dr. Lee","due":"2026-12-10"}'
#   dash.sh PATCH  todos/3 '{"done":true}'
#   dash.sh DELETE todos/3
# Reads DASH_URL and DASH_TOKEN from dashboard.env (next to this script, or $DASH_ENV_FILE).
# Prints the HTTP status and response body. Exits non-zero on any error. Never retries.
set -u

if [ $# -lt 2 ]; then echo "usage: dash.sh <GET|POST|PATCH|DELETE> <path> [json-body]" >&2; exit 2; fi
method=$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')
path=${2#/}; path=${path#api/}
body=${3:-}

ENV_FILE="${DASH_ENV_FILE:-$(cd "$(dirname "$0")" && pwd)/dashboard.env}"
[ -f "$ENV_FILE" ] || { echo "missing env file: $ENV_FILE (copy dashboard.env.example)" >&2; exit 2; }

DASH_URL=""; DASH_TOKEN=""
while IFS='=' read -r k v || [ -n "$k" ]; do
  v=${v%$'\r'}
  case "$k" in DASH_URL) DASH_URL=${v%/};; DASH_TOKEN) DASH_TOKEN=$v;; esac
done < "$ENV_FILE"
[ -n "$DASH_URL" ] || { echo "DASH_URL not set in $ENV_FILE" >&2; exit 2; }
# Writes always need the token; reads send it too when present (trips, the digest, and the hidden to-do refs need it).
if [ "$method" != GET ] && [ -z "$DASH_TOKEN" ]; then echo "DASH_TOKEN not set in $ENV_FILE" >&2; exit 2; fi

# The token goes to curl on stdin (-K -), so it never shows up in a process list or the bot's own command text.
cfg='header = "content-type: application/json"'
[ -n "$DASH_TOKEN" ] && cfg=$cfg$'\n'"header = \"Authorization: Bearer $DASH_TOKEN\""
args=(-sS -m 20 -X "$method" -w $'\n%{http_code}' -K -)
[ -n "$body" ] && args+=(--data "$body")

out=$(printf '%s\n' "$cfg" | curl "${args[@]}" "$DASH_URL/api/$path") || { echo "request failed (network/timeout). Nothing was confirmed." >&2; exit 1; }
status=${out##*$'\n'}
resp=${out%$'\n'*}
echo "HTTP $status"
echo "$resp"
case "$status" in 2??) exit 0 ;; *) exit 1 ;; esac
