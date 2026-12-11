#!/usr/bin/env bash
# =============================================================================
#  Anime NOVA — نشر تحديث هوائي (OTA) لتطبيق الموبايل بدون بناء APK جديد
#  الاستخدام على السيرفر: bash /opt/anime-nova/scripts/publish-ota.sh
# =============================================================================
set -e

APP_DIR="/opt/anime-nova"
cd "$APP_DIR"

echo "🚀 جاري تجهيز ونشر التحديث الهوائي (OTA) لتطبيق الموبايل..."
# حماية: لا تمسح تعديلات متتبعة غير محفوظة بصمت؛ انسخ فروقها أولا
DIRTY=$(git diff --name-only | grep -v -E "^(artifacts/api-server/data/stardima-v2-details.json|src/data/episode_titles_ar.json)$" || true)
if [ -n "$DIRTY" ]; then
  BK="/opt/backups/pre-reset-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$BK"
  git diff > "$BK/dirty.patch"
  echo "$DIRTY" > "$BK/files.txt"
  echo "WARNING: backed up uncommitted tracked changes to $BK before reset:"
  echo "$DIRTY"
fi
git fetch origin main && git reset --hard origin/main

NODE_ENV="" pnpm install --prefer-offline --ignore-scripts 2>/dev/null || NODE_ENV="" pnpm install --ignore-scripts

EXPO_PUBLIC_DOMAIN="${EXPO_PUBLIC_DOMAIN:-https://anime-nova.top}" \
  pnpm --filter @workspace/nova-mobile run export:ota

echo "✅ تم نشر تحديث الـ OTA بنجاح! سيصل للمستخدمين تلقائياً عند فتح التطبيق."
