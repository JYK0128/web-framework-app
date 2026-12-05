#!/bin/sh
set -eu

api=${1:-}
case "$api" in
  admin-api|service-api) ;;
  *) echo 'Usage: sh scripts/deploy-api.sh admin-api|service-api' >&2; exit 2 ;;
esac

service_stopped=0
migration_started=0

compose() {
  pnpm exec dotenvx run -f env/.env.keys -f env/.env.prd -- docker compose -f docker-compose.prd.yml "$@"
}

recover_failure() {
  status=$?
  trap - EXIT
  if [ "$status" -ne 0 ]; then
    if [ "$migration_started" -eq 1 ]; then
      echo "${api} deployment failed after migration began; leaving it stopped because the previous image may be incompatible with the migrated schema." >&2
      compose stop --timeout 15 "$api" || true
    elif [ "$service_stopped" -eq 1 ]; then
      echo "${api} deployment failed before migration; restarting its previous container." >&2
      compose start "$api" || true
    fi
  fi
  exit "$status"
}
trap recover_failure EXIT

pnpm "pull:$api"
service_stopped=1
compose stop --timeout 15 "$api"
migration_started=1
pnpm "migrate:$api"
compose up -d --no-deps --wait --wait-timeout 900 "$api"
