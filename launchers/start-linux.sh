#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "需要 Node.js 18+（https://nodejs.org/）。VoxelMC 自研核心不需要 Java，也不需要 server.jar。"
  exit 1
fi
exec node bin/voxel-server.js start "$@"
