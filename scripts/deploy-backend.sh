#!/usr/bin/env bash
set -euo pipefail

case "$DEPLOY_ENVIRONMENT" in
  production) project_ref="$PRODUCTION_SUPABASE_PROJECT_REF" ;;
  staging) project_ref="$STAGING_SUPABASE_PROJECT_REF" ;;
  *) echo "::error::Ambiente do Supabase inválido." >&2; exit 1 ;;
esac

if [[ ! "$project_ref" =~ ^[a-z]{20}$ ]] ||
   [[ "$DEPLOY_ENVIRONMENT" == staging && "$project_ref" == "$PRODUCTION_SUPABASE_PROJECT_REF" ]]; then
  echo "::error::Configure uma referência válida e exclusiva para o projeto Supabase do ambiente." >&2
  exit 1
fi

if [[ "$DEPLOY_ENVIRONMENT" == production ]]; then
  latest_main=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)
  if [[ "$GITHUB_SHA" != "$latest_main" ]]; then
    echo "::error::A execução de produção está desatualizada. Inicie uma execução para o commit atual de main." >&2
    exit 1
  fi
fi

if [[ "$DEPLOY_ENVIRONMENT" != production && "$GITHUB_EVENT_NAME" == push ]]; then
  if [[ "$PUSH_BEFORE_SHA" == 0000000000000000000000000000000000000000 ]]; then
    backend_files=$(git ls-tree -r --name-only "$GITHUB_SHA" -- supabase/)
    if [[ -z "$backend_files" ]]; then
      echo "Nenhuma alteração de backend neste push."
      exit 0
    fi
  elif git diff --quiet "$PUSH_BEFORE_SHA" "$GITHUB_SHA" -- supabase/; then
    echo "Nenhuma alteração de backend neste push."
    exit 0
  else
    diff_status=$?
    if [[ "$diff_status" -ne 1 ]]; then
      exit "$diff_status"
    fi
  fi
fi

if [[ -z "$SUPABASE_ACCESS_TOKEN" || -z "$SUPABASE_DB_PASSWORD" ]]; then
  echo "::error::Configure SUPABASE_ACCESS_TOKEN e SUPABASE_DB_PASSWORD nos segredos do ambiente." >&2
  exit 1
fi

functions=$(node scripts/verify-edge-functions.mjs --list)
mapfile -t function_names <<< "$functions"
npm exec -- supabase db push --remote="$project_ref" --include-all --yes
npm exec -- supabase functions deploy --remote="$project_ref" --use-api --yes "${function_names[@]}"
