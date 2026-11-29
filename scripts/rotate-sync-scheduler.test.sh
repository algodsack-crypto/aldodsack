#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT

mkdir "$root/bin"
cat > "$root/bin/npm" <<'SH'
#!/usr/bin/env bash
echo "npm $*" >> "$ROTATION_LOG"
if [[ " $* " == *" functions deploy "* && "${FAIL_DEPLOY:-0}" == 1 ]]; then exit 40; fi
SH
cat > "$root/bin/openssl" <<'SH'
#!/usr/bin/env bash
printf '%064d\n' 0
SH
cat > "$root/bin/curl" <<'SH'
#!/usr/bin/env bash
config=${2:?}
url=$(sed -n 's/^url = "\(.*\)"/\1/p' "$config")
endpoint=${url##*/}
echo "curl $endpoint" >> "$ROTATION_LOG"
if [[ "$endpoint" == "${FAIL_ENDPOINT:-}" ]]; then exit 22; fi
printf '{"installed":true}\n'
SH
chmod +x "$root/bin/"*

run_rotation(){
  : > "$root/log"
  PATH="$root/bin:$PATH" ROTATION_LOG="$root/log" FAIL_DEPLOY="${1:-0}" FAIL_ENDPOINT="${2:-}" \
    bash scripts/rotate-sync-scheduler.sh abcdefghijklmnopqrst sync-scheduler marketplace-worker >/dev/null 2>&1
}

if run_rotation 1; then echo 'function deploy failure was ignored' >&2; exit 1; fi
! grep -q 'secrets set' "$root/log"
! grep -q '^curl ' "$root/log"

if run_rotation 0 install; then echo 'install failure was ignored' >&2; exit 1; fi
grep -q 'functions deploy' "$root/log"
grep -q 'secrets set' "$root/log"
grep -q '^curl ready$' "$root/log"
grep -q '^curl install$' "$root/log"
! grep -q '^curl health$' "$root/log"

if run_rotation 0 health; then echo 'health failure was ignored' >&2; exit 1; fi
grep -q '^curl rollback$' "$root/log"

run_rotation
expected=$'curl ready\ncurl install\ncurl health\ncurl finalize'
actual=$(grep '^curl ' "$root/log")
[[ "$actual" == "$expected" ]]
