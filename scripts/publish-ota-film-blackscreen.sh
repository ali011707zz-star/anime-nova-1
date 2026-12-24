#!/usr/bin/env bash
# نشر OTA نسخة Nova Film الخاصة (شاشة سوداء) فقط — معزول عن العامة وAnime Nova
# الاستخدام على الخادم من فرع nova-film-blackscreen-special:
#   bash scripts/publish-ota-film-blackscreen.sh
set -euo pipefail
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "nova-film-blackscreen-special" ] && [ "${ALLOW_DETACHED:-}" != "1" ]; then
  echo "ERROR: must run from nova-film-blackscreen-special branch (current: $BRANCH)"; exit 1
fi
DEST=/opt/nova-film-blackscreen-ota/ota-dist
# Snapshot other channels; fail if any changes during this publish.
snap() {
  for u in api/ota/status api/ota-blackscreen/status api/ota-film/status; do
    curl -s "https://anime-nova.top/$u" | head -c 400; echo
  done
}
BEFORE="$(snap)"
EXPO_PUBLIC_DOMAIN="${EXPO_PUBLIC_DOMAIN:-https://anime-nova.top}" \
  pnpm --filter @workspace/nova-film run export:ota
SRC=artifacts/nova-film/ota-dist
test -f "$SRC/ota-manifest.json"
grep -q '1.1.1-blackscreen-special' "$SRC/ota-manifest.json" || { echo "ERROR: unexpected runtime"; exit 1; }
grep -q 'ota-film-blackscreen/manifest' "$SRC/ota-manifest.json" || { echo "ERROR: unexpected updates url"; exit 1; }
grep -q 'com.nova.film' "$SRC/ota-manifest.json" || { echo "ERROR: unexpected package"; exit 1; }
mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST.next" && mkdir -p "$DEST.next" && cp -a "$SRC"/. "$DEST.next"/
if [ -d "$DEST" ]; then mv "$DEST" "$DEST.prev.$(date +%Y%m%d%H%M%S)"; fi
mv "$DEST.next" "$DEST"
AFTER="$(snap)"
if [ "$BEFORE" != "$AFTER" ]; then echo "ERROR: another OTA channel changed during publish"; exit 1; fi
echo "✅ Nova Film black-screen special OTA published to $DEST"
curl -s https://anime-nova.top/api/ota-film-blackscreen/status || true
echo
