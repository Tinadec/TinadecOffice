#!/usr/bin/env bash
set -euo pipefail

# Install Git LFS
sudo apt update
sudo apt install git-lfs

cd "$(dirname "$0")/.."

# Single lockfile covers apps/* and TinadecGateway; postinstall links optional AI dirs.
bun install --frozen-lockfile

# Pinned ripgrep for file_search (used by `bun run dev` and the Tools tests).
bun scripts/setup-ripgrep.mjs

# Linux sandbox backend (bubblewrap). It downloads and builds the pinned source, so
# offline container creation must not fail; rerun `bun run setup:bwrap` when online.
if ! bun run setup:bwrap; then
  echo "[post-create] bubblewrap staging skipped; run 'bun run setup:bwrap' once network is available." >&2
fi
