#!/bin/sh
# Keeps a buZZprep server in step with GitHub. When origin/main has a new commit, it fast-forwards
# this checkout, rebuilds the image and restarts the containers; otherwise it does nothing.
# buzzprep-update.timer runs it every 2 minutes, and running it by hand is safe too.
# Set it up with deploy/auto-update/install.sh, which writes /etc/buzzprep-update.conf.
#
# - It only fast-forwards, so local edits to tracked files make it stop rather than be lost.
#   .env isn't tracked and is never touched.
# - A commit that fails to build leaves the running containers as they are. A failed commit isn't
#   tried again every 2 minutes; the next commit is. To try it again now: buzzprep-update --retry
set -eu

conf=${BUZZPREP_CONF:-/etc/buzzprep-update.conf}
# shellcheck source=/dev/null
if [ -r "$conf" ]; then . "$conf"; fi
dir=${BUZZPREP_DIR:?set BUZZPREP_DIR in /etc/buzzprep-update.conf: run deploy/auto-update/install.sh}
compose_file=${BUZZPREP_COMPOSE_FILE:-docker-compose.yml}
state=${BUZZPREP_STATE_DIR:-/var/lib/buzzprep-update}
mkdir -p "$state"

# One run at a time: the timer and a manual run never build at once.
exec 9> "$state/lock"
if ! flock -n 9; then
  echo "Another update is running."
  exit 0
fi

if [ "${1:-}" = "--retry" ]; then rm -f "$state/failed"; fi

# The checkout may belong to another user than the one running this.
g() { git -c safe.directory="$dir" -C "$dir" "$@"; }

g fetch --quiet origin main
target=$(g rev-parse origin/main)
if [ "$target" = "$(cat "$state/deployed" 2> /dev/null || true)" ]; then exit 0; fi
if [ "$target" = "$(cat "$state/failed" 2> /dev/null || true)" ]; then exit 0; fi

short=$(g rev-parse --short "$target")
echo "Updating to $short: $(g log -1 --format=%s "$target")"
g merge --quiet --ff-only "$target"

cd "$dir"
if docker compose -f "$compose_file" up -d --build --wait --wait-timeout 300; then
  echo "$target" > "$state/deployed"
  rm -f "$state/failed"
  docker image prune -f > /dev/null
  echo "Running $short"
else
  echo "$target" > "$state/failed"
  echo "$short didn't build or didn't become healthy (see above). Push a fix, or run: buzzprep-update --retry" >&2
  exit 1
fi
