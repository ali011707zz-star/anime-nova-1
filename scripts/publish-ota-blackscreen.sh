#!/usr/bin/env bash
# نشر OTA النسخة الخاصة (شاشة سوداء) فقط — معزول عن العامة وNova Film
# الاستخدام على الخادم من فرع black-screen-special:
#   bash scripts/publish-ota-blackscreen.sh
set -euo pipefail
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "black-screen-special" ] && [ "${ALLOW_DETACHED:-}" != "1" ]; then
  echo "ERROR: must run from black-screen-special branch (current: $BRANCH)"; exit 1
fi
DEST=/opt/nova-blackscreen-ota/ota-dist
EXPO_PUBLIC_DOMAIN="${EXPO_PUBLIC_DOMAIN:-https://anime-nova.top}" \
  pnpm --filter @workspace/nova-mobile run export:ota
SRC=artifacts/nova-mobile/ota-dist
test -f "$SRC/ota-manifest.json"
grep -q '1.0.15-blackscreen-special' "$SRC/ota-manifest.json" || { echo "ERROR: unexpected runtime"; exit 1; }
mkdir -p "$DEST"
rm -rf "$DEST" && mkdir -p "$DEST" && cp -a "$SRC"/. "$DEST"/
echo "✅ Black-screen special OTA published to $DEST"
curl -s https://anime-nova.top/api/ota-blackscreen/status || true
echo
