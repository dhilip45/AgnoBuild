#!/bin/sh
# Runs before nginx starts: refuse to start without the setting the proxy needs.
if [ -z "$SERVER_PORT" ]; then
  echo "SERVER_PORT is required (set it in .env; docker compose passes it to this container)" >&2
  exit 1
fi
