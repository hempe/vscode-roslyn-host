#!/usr/bin/env bash
# Starts an Xvfb display of its own (CSLS_DISPLAY, default :86), runs test/e2e/run.mjs on it and stops
# the display again. Never uses the desktop's display. Exit code: run.mjs's.
display="${CSLS_DISPLAY:-:86}"
num="${display#:}"
if [ -e "/tmp/.X${num}-lock" ]; then
  echo "display $display is taken (/tmp/.X${num}-lock); set CSLS_DISPLAY to a free one" >&2
  exit 2
fi
Xvfb "$display" -screen 0 1600x1000x24 -nolisten tcp >/dev/null 2>&1 &
xvfb=$!
trap 'kill "$xvfb" 2>/dev/null; wait "$xvfb" 2>/dev/null' EXIT
for _ in $(seq 1 50); do [ -e "/tmp/.X11-unix/X${num}" ] && break; sleep 0.1; done
env -u WAYLAND_DISPLAY DISPLAY="$display" node "$(dirname "$0")/run.mjs" "$@"
