#!/usr/bin/env bash
set -euo pipefail

RUNNER_LOCK="/tmp/nova-film-runner.lock"
LOG="/var/log/nova-film-archiver.log"
CP_DIR="/opt/anime-nova/.vault-checkpoints"

exec 9>"$RUNNER_LOCK"
if ! flock -n 9; then
  echo "[runner] Already running — skipping duplicate launch." >> "$LOG"
  exit 0
fi

echo "" >> "$LOG"
echo "================================================================" >> "$LOG"
echo "[runner] $(date -u +%FT%TZ) Starting safe multi-batch catalog indexing (CPU<=20%, RAM<=256M, breather=90s)" >> "$LOG"
echo "================================================================" >> "$LOG"

MAX_BATCHES=40
for ((i=1; i<=MAX_BATCHES; i++)); do
  BEFORE=$(cat "$CP_DIR"/*.json 2>/dev/null | sha256sum | awk '{print $1}')
  echo "[runner] $(date -u +%FT%TZ) >>> Batch $i/$MAX_BATCHES starting..." >> "$LOG"

  /opt/anime-nova/scripts/run-safe-archiver.sh --source=all --pace=500 >> "$LOG" 2>&1 || {
    echo "[runner] $(date -u +%FT%TZ) Batch $i exited with non-zero status; sleeping 180s before retry..." >> "$LOG"
    sleep 180
    continue
  }

  AFTER=$(cat "$CP_DIR"/*.json 2>/dev/null | sha256sum | awk '{print $1}')
  if [ "$BEFORE" = "$AFTER" ]; then
    echo "[runner] $(date -u +%FT%TZ) All catalog sources reached their end (checkpoints unchanged). Stopping cleanly!" >> "$LOG"
    break
  fi

  echo "[runner] $(date -u +%FT%TZ) <<< Batch $i complete. Resting 90s for server safety..." >> "$LOG"
  sleep 90
done

echo "[runner] $(date -u +%FT%TZ) Multi-batch safe archiver finished cleanly." >> "$LOG"
