#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "需要 Node.js 18+（https://nodejs.org/）和 Java 25+（26.4.x 服务端）"
  exit 1
fi
exec node bin/voxel-server.js start "$@"
