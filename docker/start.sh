#!/bin/sh
set -e

mkdir -p /opt/atomgit

if [ ! -s /app/frontend/agent/dist/agent.bundle.js ]; then
  mkdir -p /app/frontend/agent/dist
  cp /opt/pae/agent.bundle.js /app/frontend/agent/dist/agent.bundle.js
fi

uvicorn backend.main:app --host 127.0.0.1 --port 8000 &
back_pid=$!
python frontend/app.py &
front_pid=$!

stop() {
  kill "$back_pid" "$front_pid" 2>/dev/null || true
  wait "$back_pid" "$front_pid" 2>/dev/null || true
}
trap stop INT TERM

while kill -0 "$back_pid" 2>/dev/null && kill -0 "$front_pid" 2>/dev/null; do
  sleep 1
done
stop
exit 1
