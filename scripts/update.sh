#!/bin/sh
# Brings this installation to the newest version of its branch.
set -eu

# In a function, so the shell has read everything before git replaces this file.
main() {
  cd "$(dirname "$0")/.."
  git pull --ff-only
  docker compose up -d --build --wait --wait-timeout 300
  # Only older builds of Podkiln itself; images of pods are left alone.
  docker image prune -f --filter label=org.opencontainers.image.title=podkiln
  echo "Podkiln now runs $(git log -1 --format='%h %s')"
  exit
}
main
