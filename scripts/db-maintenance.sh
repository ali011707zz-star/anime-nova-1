#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="/opt/backups/pg-daily"
mkdir -p "$BACKUP_DIR"

# Load Telegram credentials from .env if present (for disk warning only)
TG_TOKEN=""
TG_CHAT=""
if [ -f /opt/anime-nova/.env ]; then
  TG_TOKEN=$(grep -E '^TELEGRAM_BOT_TOKEN=' /opt/anime-nova/.env | head -n1 | cut -d= -f2- | tr -d "\"'\r")
  TG_CHAT=$(grep -E '^TELEGRAM_CHAT_ID=' /opt/anime-nova/.env | head -n1 | cut -d= -f2- | tr -d "\"'\r")
fi

# 1) Daily compressed backup of user/app tables + full DB (keep 7 days)
STAMP=$(date +%Y%m%d)
TMP_FILE="$BACKUP_DIR/anime_nova_${STAMP}.dump.tmp"
OUT_FILE="$BACKUP_DIR/anime_nova_${STAMP}.dump"
su - postgres -c "pg_dump -Fc --exclude-table-data=mobile_push_deliveries anime_nova" > "$TMP_FILE"
mv "$TMP_FILE" "$OUT_FILE"
find "$BACKUP_DIR" -name 'anime_nova_*.dump' -type f -mtime +6 -delete

# 2) Prune high-churn operational logs to prevent disk bloat
su - postgres -c "psql -d anime_nova -v ON_ERROR_STOP=1" << 'SQL'
DELETE FROM mobile_push_deliveries
 WHERE status IN ('sent', 'invalid_token', 'failed')
   AND created_at < NOW() - INTERVAL '14 days';
DELETE FROM analytics_sessions
 WHERE last_seen_at < NOW() - INTERVAL '90 days';
DELETE FROM analytics_episode_views
 WHERE viewed_at < NOW() - INTERVAL '90 days';
VACUUM (ANALYZE) mobile_push_deliveries;
VACUUM (ANALYZE) analytics_sessions;
VACUUM (ANALYZE) analytics_episode_views;
SQL

# 3) Disk space guardrail (>88% sends one alert)
USED_PCT=$(df -P / | awk 'NR==2 {gsub("%",""); print $5}')
if [ "${USED_PCT:-0}" -ge 88 ] && [ -n "$TG_TOKEN" ] && [ -n "$TG_CHAT" ]; then
  curl -sS -X POST "https://api.telegram.org/bot${TG_TOKEN}/sendMessage" \
    -d "chat_id=${TG_CHAT}" \
    --data-urlencode "text=⚠️ تنبيه مساحة السيرفر (Anime NOVA): القرص وصل إلى ${USED_PCT}% — يُرجى الفحص قبل الامتلاء." >/dev/null || true
fi
