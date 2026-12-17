#!/bin/bash
# Optional local PDF renderer for the desktop app, never installed on startup.
set -eu
umask 077
test "$(uname -sm)" = 'Darwin arm64'
cd "$(dirname "$0")"
home="$HOME/Library/Application Support/com.ldjx.accountmanager/tools"
dest="$home/office-0.2.5"
mkdir -p "$home"
if test -e "$dest"; then echo '本地渲染器目录已存在，未覆盖'; exit 1; fi
stage="$(mktemp -d "$home/office-XXXXXX")"
trap 'rm -rf "$stage"' EXIT
cp package.json package-lock.json "$stage/"
npm ci --prefix "$stage" --ignore-scripts --no-audit --no-fund
ln -s "$(command -v node)" "$stage/node"
env -i HOME="$stage" PATH=/usr/bin:/bin "$stage/node" "$stage/node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js" capabilities --json >/dev/null
mv "$stage" "$dest"
