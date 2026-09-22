#!/bin/sh
set -eu
dest=/app/frontend/agent/dist/agent.bundle.js
if [ ! -s "$dest" ]; then
  mkdir -p "$(dirname "$dest")"
  cp /opt/pae/agent.bundle.js "$dest"
fi
exec "$@"
