#!/bin/sh
set -eu
if [ "${2:-}" = migrate ]; then
  export DATABASE_URL="postgres://neuro:$(cat /keys/postgres)@postgres/neuro"
elif [ "$1" = dataset-processor ]; then
  export NC_MIGRATED=1
  export DATABASE_URL="postgres://nc_worker:$(cat /keys/worker_db)@postgres/neuro"
  export CLICKHOUSE_PASSWORD="$(cat /keys/clickhouse)"
else
  export NC_MIGRATED=1
  export DATABASE_URL="postgres://nc_api:$(cat /keys/api_db)@postgres/neuro"
  export REDIS_URL="redis://:$(cat /keys/redis)@redis:6379/"
fi
exec "$@"
