#!/bin/sh
set -eu
umask 077
for name in postgres redis clickhouse admin operator viewer metrics grafana api_db worker_db; do
  file="/keys/$name"
  if [ ! -s "$file" ]; then
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$file.tmp"
    mv "$file.tmp" "$file"
  fi
  chmod 444 "$file"
done
for key in admin operator viewer metrics redis api_db; do cp "/keys/$key" /api/; done
cp /keys/postgres /keys/api_db /keys/worker_db /migrate/
cp /keys/clickhouse /keys/worker_db /worker/
cp /keys/postgres /pg/
cp /keys/redis /redis/
cp /keys/clickhouse /ch/
cp /keys/metrics /prom/
cp /keys/grafana /grafana/
chmod 444 /api/* /migrate/* /worker/* /pg/* /redis/* /ch/* /prom/* /grafana/*
chown 10001:10001 /models /datasets
