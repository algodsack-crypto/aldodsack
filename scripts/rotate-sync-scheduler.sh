#!/usr/bin/env bash
set -euo pipefail

project_ref=${1:?Informe a referência do projeto Supabase.}
shift
if [[ ! "$project_ref" =~ ^[a-z]{20}$ || "$#" -eq 0 ]]; then
  echo '::error::Referência Supabase ou lista de funções inválida.' >&2
  exit 1
fi

# Deploy first: old Edge key and cron remain untouched if function publication fails.
npm exec -- supabase functions deploy --remote="$project_ref" --use-api --yes "$@"

umask 077
rotation_dir=$(mktemp -d)
trap 'rm -rf "$rotation_dir"' EXIT
scheduler_key=$(openssl rand -hex 32)
printf 'SYNC_SCHEDULER_KEY=%s\n' "$scheduler_key" > "$rotation_dir/edge.env"
npm exec -- supabase secrets set --remote="$project_ref" --env-file "$rotation_dir/edge.env" --yes

project_url="https://${project_ref}.supabase.co"
request(){
  local action=$1 config="$rotation_dir/curl-$1.conf"
  {
    printf 'url = "%s/functions/v1/sync-scheduler/%s"\n' "$project_url" "$action"
    printf 'request = "POST"\n'
    printf 'header = "Authorization: Bearer %s"\n' "$scheduler_key"
    printf 'header = "Content-Type: application/json"\n'
    printf 'fail-with-body\nsilent\nshow-error\n'
  } > "$config"
  curl --config "$config"
}

request ready
request install
if ! request health; then
  echo '::error::Health check da nova chave falhou; restaurando chave e cron anteriores.' >&2
  request rollback || echo '::error::Rollback automático falhou; a chave anterior continua em grace no Vault.' >&2
  exit 1
fi
request finalize
printf '\n'
unset scheduler_key
