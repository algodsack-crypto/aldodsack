#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tool_root="$project_root/.tools"
user_bin="${XDG_BIN_HOME:-$HOME/.local/bin}"
mkdir -p "$tool_root/bin" "$tool_root/caveman" "$user_bin"

export RTK_TELEMETRY_DISABLED=1
export HEADROOM_BEACON=off
export HEADROOM_TELEMETRY=off
export HEADROOM_OFFLINE=1
export DO_NOT_TRACK=1

if [[ ! -x "$tool_root/bin/rtk" ]] || [[ "$($tool_root/bin/rtk --version 2>/dev/null)" != "rtk 1.2.1" ]]; then
  installer="$(mktemp /tmp/rtk-install.XXXXXX)"
  trap 'rm -f "$installer"' EXIT
  curl -fsSL https://raw.githubusercontent.com/rtk-ai/rtk/v1.2.1/install.sh -o "$installer"
  printf '%s  %s\n' '85ae798116fa0dda42a627333b36903b71291785c7395ad3634f8419f7adaeb5' "$installer" | sha256sum --check --status
  RTK_VERSION=v1.2.1 RTK_INSTALL_DIR="$tool_root/bin" sh "$installer"
fi

if [[ ! -x "$tool_root/caveman/node_modules/.bin/caveman" ]] || ! "$tool_root/caveman/node_modules/.bin/caveman" --version 2>/dev/null | grep -q '"version": "5.0.0"'; then
  npm install --prefix "$tool_root/caveman" --ignore-scripts --no-audit --no-fund @caveman-ai/cli@5.0.0
fi
if [[ ! -x "$HOME/.caveman/bin/caveman-proxy" ]]; then
  DO_NOT_TRACK=1 CAVEMAN_TELEMETRY=0 "$tool_root/caveman/node_modules/.bin/caveman" setup --install --json
fi

if [[ ! -x "$tool_root/bin/headroom" ]] || [[ "$($tool_root/bin/headroom --version 2>/dev/null)" != "headroom, version 0.45.0" ]]; then
  UV_TOOL_DIR="$tool_root/uv-tools" UV_TOOL_BIN_DIR="$tool_root/bin" \
    uv tool install --python 3.12 --force 'headroom-ai[mcp]==0.45.0'
fi

ln -sfn "$tool_root/bin/rtk" "$user_bin/rtk"
ln -sfn "$tool_root/bin/headroom" "$user_bin/headroom"
ln -sfn "$tool_root/caveman/node_modules/.bin/caveman" "$user_bin/caveman"

"$project_root/.codex/test-token-tools.sh"
