#!/bin/sh
# Creates .env with fresh secrets. Never overwrites an existing one.
set -eu
cd "$(dirname "$0")/.."
if [ -e .env ]; then
  echo ".env already exists; leaving it untouched." >&2
  exit 1
fi
random() { head -c 32 /dev/urandom | "$@"; }
gid() { getent group "$1" 2>/dev/null | cut -d: -f3; }
groups=$(printf '%s\n%s\n' "$(gid video)" "$(gid render)" | grep . | paste -sd, - || true)
umask 077
cat > .env <<ENV
POSTGRES_PASSWORD=$(random od -An -tx1 | tr -d ' \n')
PODKILN_SECRET_KEY=$(random base64 | tr -d '\n')
DOCKER_GID=$(stat -c %g /var/run/docker.sock 2>/dev/null || echo 0)
PODKILN_GPU=amd
PODKILN_GPU_GROUPS=$groups
PODKILN_DATA_DIR=${PODKILN_DATA_DIR:-/srv/podkiln}
PODKILN_EXTRA_ROOTS=${PODKILN_EXTRA_ROOTS:-}
PODKILN_BIND=0.0.0.0
PODKILN_PORT=7070
PODKILN_POD_PORTS=7100-7149
ENV
if [ -n "${PODKILN_EXTRA_ROOTS:-}" ] && [ ! -e docker-compose.override.yml ]; then
  {
    printf 'services:\n  podkiln:\n    volumes:\n'
    printf '%s\n' "$PODKILN_EXTRA_ROOTS" | tr ':' '\n' | grep . | sed 's|.*|      - "&:&"|'
  } > docker-compose.override.yml
fi
data=${PODKILN_DATA_DIR:-/srv/podkiln}
if ! { mkdir -p "$data" && chown 1000:1000 "$data"; } 2>/dev/null; then
  echo "Please run: sudo mkdir -p $data && sudo chown 1000:1000 $data" >&2
fi
echo "Wrote .env. Next: docker compose up -d --build"
