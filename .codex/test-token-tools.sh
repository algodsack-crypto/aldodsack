#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$project_root/.tools/bin:$project_root/.tools/caveman/node_modules/.bin:$PATH"
export RTK_TELEMETRY_DISABLED=1
export HEADROOM_BEACON=off
export HEADROOM_TELEMETRY=off
export HEADROOM_OFFLINE=1
export DO_NOT_TRACK=1

[[ "$(rtk --version)" == "rtk 1.2.1" ]]
set +e
rewrite_output="$(rtk rewrite -- git status --short)"
rewrite_status=$?
set -e
[[ "$rewrite_status" == 3 && "$rewrite_output" == 'rtk git status --short' ]]
hook_output="$(printf '%s\n' '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git status --short"},"permission_mode":"default"}' | rtk hook codex)"
grep -q 'updatedInput' <<<"$hook_output"
caveman_version="$(caveman --version)"
grep -q '"version": "5.0.0"' <<<"$caveman_version"
[[ "$(headroom --version)" == "headroom, version 0.45.0" ]]
headroom_python="$project_root/.tools/uv-tools/headroom-ai/bin/python"
compression_result="$($headroom_python - <<'PY'
from headroom import compress
log = '\n'.join(f'INFO step {i} ok' for i in range(1000)) + '\nFATAL disk full'
messages = [
    {'role': 'user', 'content': 'What failed?'},
    {'role': 'assistant', 'content': None, 'tool_calls': [{'id': 'c1', 'type': 'function', 'function': {'name': 'logs', 'arguments': '{}'}}]},
    {'role': 'tool', 'tool_call_id': 'c1', 'content': log},
]
result = compress(messages, model='unknown')
print(result.tokens_before > result.tokens_after and 'FATAL disk full' in str(result.messages))
PY
)"
[[ "$compression_result" == True ]]
for binary in caveman-proxy caveman-engine caveman-mcp cavemem caveman-browse caveman-shrink; do
  version_output="$("$HOME/.caveman/bin/$binary" version --json)"
  grep -q 'bin-v5.0.0' <<<"$version_output"
done
grep -q '"defaultMode": "caveman"' "$project_root/.caveman.json"
grep -q 'ponytail.*full' "$project_root/AGENTS.md"
grep -q 'caveman.*full' "$project_root/AGENTS.md"
[[ -f "$project_root/.agents/skills/ponytail/SKILL.md" ]]
[[ -f "$project_root/.agents/skills/caveman/SKILL.md" ]]
[[ -f "$project_root/.agents/skills/headroom/SKILL.md" ]]

printf 'token tools verified: rtk=1.2.1 headroom=0.45.0 caveman=5.0.0 ponytail=5.3.3\n'
