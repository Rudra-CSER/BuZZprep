#!/bin/sh
# One-time setup on the server, run from the checkout that runs buZZprep:
#   sudo sh deploy/auto-update/install.sh                             # docker-compose.yml
#   sudo sh deploy/auto-update/install.sh docker-compose.tunnel.yml   # Cloudflare Tunnel setup
# Installs buzzprep-update and a systemd timer that runs it every 2 minutes. Run it again after
# files in deploy/auto-update/ change.
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "Run it as root: sudo sh $0 ${1:-}" >&2
  exit 1
fi
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
compose_file=${1:-docker-compose.yml}
if [ ! -f "$repo/$compose_file" ]; then
  echo "$repo/$compose_file doesn't exist." >&2
  exit 1
fi
for tool in git docker flock systemctl; do
  if ! command -v "$tool" > /dev/null; then
    echo "$tool is missing." >&2
    exit 1
  fi
done

printf "BUZZPREP_DIR='%s'\nBUZZPREP_COMPOSE_FILE='%s'\n" "$repo" "$compose_file" > /etc/buzzprep-update.conf
install -m 755 "$here/buzzprep-update.sh" /usr/local/bin/buzzprep-update
install -m 644 "$here/buzzprep-update.service" "$here/buzzprep-update.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now buzzprep-update.timer

echo "Done: $repo now follows main on GitHub, checked every 2 minutes."
echo "  Next check:  systemctl list-timers buzzprep-update.timer"
echo "  What it did: journalctl -u buzzprep-update -n 30"
echo "  Check now:   systemctl start buzzprep-update"
echo "  Turn it off: systemctl disable --now buzzprep-update.timer"
