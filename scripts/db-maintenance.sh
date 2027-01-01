#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="/opt/backups/pg-daily"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

TG_TOKEN=""
TG_CHAT=""
APP_SECRET=""
if [ -f /opt/anime-nova/.env ]; then
  TG_TOKEN=$(grep -E '^TELEGRAM_BOT_TOKEN=' /opt/anime-nova/.env | head -n1 | cut -d= -f2- | tr -d "\"'\r")
  TG_CHAT=$(grep -E '^TELEGRAM_CHAT_ID=' /opt/anime-nova/.env | head -n1 | cut -d= -f2- | tr -d "\"'\r")
  APP_SECRET=$(grep -E '^APP_SECRET=' /opt/anime-nova/.env | head -n1 | cut -d= -f2- | tr -d "\"'\r")
fi

STAMP=$(date +%Y%m%d)

# 1) Daily compressed full DB backup on local persistent disk (keep 7 days)
TMP_FILE="$BACKUP_DIR/anime_nova_${STAMP}.dump.tmp"
OUT_FILE="$BACKUP_DIR/anime_nova_${STAMP}.dump"
su - postgres -c "pg_dump -Fc --exclude-table-data=mobile_push_deliveries anime_nova" > "$TMP_FILE"
chmod 600 "$TMP_FILE"
mv "$TMP_FILE" "$OUT_FILE"
find "$BACKUP_DIR" -name 'anime_nova_*.dump' -type f -mtime +6 -delete

# 2) Daily encrypted off-site backup of all core user/account/watchlist tables (~1.5 MB) to private Telegram admin chat
if [ -n "$TG_TOKEN" ] && [ -n "$TG_CHAT" ] && [ -n "$APP_SECRET" ]; then
  CORE_RAW="$BACKUP_DIR/nova_users_${STAMP}.dump"
  CORE_ENC="$BACKUP_DIR/nova_users_${STAMP}.dump.enc"
  su - postgres -c "pg_dump -Fc \
    -t users -t favorites -t watch_history -t watch_progress \
    -t comments -t comment_likes \
    -t film_users -t film_favorites -t film_watch_history -t film_watch_progress \
    -t film_comments -t film_comment_likes \
    -t app_config -t linked_devices -t mobile_push_tokens -t mobile_episode_alerts -t notifications \
    anime_nova" > "$CORE_RAW"
  openssl enc -aes-256-cbc -pbkdf2 -salt -in "$CORE_RAW" -out "$CORE_ENC" -pass "pass:${APP_SECRET}"
  rm -f "$CORE_RAW"
  chmod 600 "$CORE_ENC"

  USERS_CNT=$(su - postgres -c "psql -d anime_nova -Atc 'SELECT count(*) FROM users;'" 2>/dev/null || echo "?")
  FAVS_CNT=$(su - postgres -c "psql -d anime_nova -Atc 'SELECT count(*) FROM favorites;'" 2>/dev/null || echo "?")
  HIST_CNT=$(su - postgres -c "psql -d anime_nova -Atc 'SELECT count(*) FROM watch_history;'" 2>/dev/null || echo "?")
  ENC_SIZE=$(du -h "$CORE_ENC" | awk '{print $1}')

  TG_RESP=$(curl -sS --max-time 60 -X POST "https://api.telegram.org/bot${TG_TOKEN}/sendDocument" \
    -F "chat_id=${TG_CHAT}" \
    -F "document=@${CORE_ENC}" \
    -F "caption=🛡️ نسخة احتياطية مشفّرة يومية — Anime NOVA (${STAMP})
• الحسابات: ${USERS_CNT} | المفضلة: ${FAVS_CNT} | السجل: ${HIST_CNT}
• الحجم المشفّر: ${ENC_SIZE} (AES-256)
• تُفك باستخدام APP_SECRET المحفوظ في .env" || echo '{"ok":false}')

  if echo "$TG_RESP" | grep -q '"ok":true'; then
    echo "[db-maintenance] Off-site encrypted Telegram backup sent OK (${ENC_SIZE})"
  else
    echo "[db-maintenance] Off-site Telegram backup warning: ${TG_RESP:0:180}"
  fi
  rm -f "$CORE_ENC"
fi

# 3) Prune high-churn operational logs to prevent disk bloat (never touches user tables)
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

# 4) Disk space guardrail (>88% sends Telegram alert)
USED_PCT=$(df -P / | awk 'NR==2 {gsub("%",""); print $5}')
if [ "${USED_PCT:-0}" -ge 88 ] && [ -n "$TG_TOKEN" ] && [ -n "$TG_CHAT" ]; then
  curl -sS -X POST "https://api.telegram.org/bot${TG_TOKEN}/sendMessage" \
    -d "chat_id=${TG_CHAT}" \
    --data-urlencode "text=⚠️ تنبيه مساحة السيرفر (Anime NOVA): القرص وصل إلى ${USED_PCT}% — يُرجى الفحص قبل الامتلاء." >/dev/null || true
fi
