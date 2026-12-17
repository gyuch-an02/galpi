#!/usr/bin/env bash
# Set one version everywhere: the PC app, its Rust shell, and the phone app.
# usage: scripts/bump.sh 0.1.18
set -euo pipefail
v="$1"
cd "$(dirname "$0")/.."
old=$(node -p "require('./app/package.json').version")
sed -i "s/\"version\": \"$old\"/\"version\": \"$v\"/" app/package.json app/src-tauri/tauri.conf.json mobile/package.json mobile/src-tauri/tauri.conf.json
sed -i "0,/^version = \"$old\"/s//version = \"$v\"/" app/src-tauri/Cargo.toml mobile/src-tauri/Cargo.toml
(cd app && npm install --package-lock-only >/dev/null)
(cd mobile && npm install --package-lock-only >/dev/null)
grep -H '"version"' app/package.json app/src-tauri/tauri.conf.json mobile/package.json mobile/src-tauri/tauri.conf.json
grep -H '^version' app/src-tauri/Cargo.toml mobile/src-tauri/Cargo.toml
