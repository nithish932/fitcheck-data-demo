#!/bin/bash
# Starts the FitCheck data demo and opens it in the browser. Ctrl+C stops it.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null; then
  [ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null
  command -v node >/dev/null || { echo "Node is not installed. Get it from https://nodejs.org"; exit 1; }
fi
if [ ! -f .env ]; then
  cp .env.example .env && chmod 600 .env
  echo "Created .env. Add your API keys to that file, then run ./start.sh again."
fi
grep -qE '^[A-Z]+_KEY=.' .env || echo "No API keys yet: only the Case studies page will show results."

PORT=$(sed -n 's/^PORT=//p' .env); PORT=${PORT:-4600}
URL="http://localhost:$PORT"
show() { [ -n "$NO_OPEN" ] || open "$URL" 2>/dev/null || xdg-open "$URL" 2>/dev/null || true; }

# An older copy of this demo is replaced, so you always get the newest version.
if curl -s -m 2 "$URL" | grep -q '<title>FitCheck data demo'; then
  echo "Replacing the copy that was already running."
  for PID in $(lsof -ti "tcp:$PORT" -sTCP:LISTEN); do
    PARENT=$(ps -o ppid= -p "$PID" | tr -d ' ')
    ps -o command= -p "$PARENT" | grep -q 'node --watch.*server.mjs' && kill "$PARENT"
    kill "$PID" 2>/dev/null
  done
  for _ in $(seq 50); do lsof -ti "tcp:$PORT" -sTCP:LISTEN >/dev/null || break; sleep 0.1; done
fi
if lsof -ti "tcp:$PORT" -sTCP:LISTEN >/dev/null; then
  echo "Port $PORT is used by another app. Change PORT in .env and try again."; exit 1
fi

( for _ in $(seq 40); do curl -s -o /dev/null "$URL" && { show; break; }; sleep 0.25; done ) &
# --watch reloads the server by itself whenever the code changes.
exec node --watch --env-file=.env server.mjs
