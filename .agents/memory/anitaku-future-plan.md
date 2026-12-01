---
name: AniTaku Future Source Plan
description: Audited findings and clean integration plan for AniTaku (Ramen/MediaFire Arabic anime source) for future implementation — no secrets stored
date: 2026-12-01
status: planned_not_enabled
---

# AniTaku — Future Anime Source Integration Plan

> **Security Note:** This document intentionally contains **no API keys, no bearer tokens, no UUID codes, and no credentials**. When implemented in the future, all auth parameters must be loaded exclusively from server-side environment variables.

## 1. Source Overview
- **App / Platform:** AniTaku (EasyPlex-based Android anime app, ~754 anime catalog stored under `series` and `movies`).
- **Real Hosts Behind UI Aliases:**
  - `Ramen SD / HD / FHD / 4K` → **MediaFire** (~96% of all links; direct MP4 with Arabic hardsubs, 360p/720p/1080p).
  - `Tofu SD / HD / FHD` → **Pixeldrain** (~3%, mostly expired `404`).
  - `Sushi FHD` → **Google Drive** (~1%, rare legacy episodes).
- **Streaming Mode:** **100% Direct-to-Phone** (no VPS proxy bandwidth required; server only fetches metadata/link and checks liveness).

## 2. Live Audit Results (2026-12-01 — 41 Anime / 120 Episodes)
Tested end-to-end including real MP4 byte-range verification (`ftyp` header + file size > 10 MB):
- **Last ~30 days (Nov 2026 ongoing/seasonal episodes):** **32 / 32 playable (100% success)** — valid MP4 files (133–588 MB), fast direct playback.
- **~5 weeks old (late Oct 2026):** 2 playable, 11 expired.
- **Older than ~5 weeks (early Oct 2026 back to 2023):** **~97% dead** (MediaFire `errno=386` deleted/expired files, Pixeldrain `404`).

## 3. API Integration Pattern (Secrets via Env Only)
Required server-side environment variables when enabled:
- `ANITAKU_API_BASE` (EasyPlex `/public/api` base URL)
- `ANITAKU_API_CODE` (EasyPlex path code)
- `ANITAKU_API_TOKEN` (static app bearer token)
- `ANITAKU_PACKAGE_NAME` (Android package header value)

Required request headers:
- `Accept: application/json`
- `packagename: <ANITAKU_PACKAGE_NAME>`
- `Authorization: Bearer <ANITAKU_API_TOKEN>`
- `User-Agent: EasyPlex (Android ...)` (required by server middleware; generic clients receive `401`)

Key endpoints:
- `GET /search/{query}/{code}` → returns `search[]` with `id`, `name`, `type` (`serie` / `movie`)
- `GET /series/show/{id}/{code}` → returns `seasons[].episodes[].videos[]` (`server`, `link`, `lang`, `created_at`)
- `GET /genres/series/all/{code}?page=N` → paginated full catalog (~754 series)

## 4. Recommended Future Implementation Rules
1. **Freshness Gate (Critical):** Only consider episode links whose `created_at` is recent (e.g., within the last 35–40 days) OR verify live MediaFire liveness (reject any redirect to `error.php` / `errno=386`) before emitting availability rows.
2. **Never Emit Dead Links:** Do not expose old archive episodes unless the MediaFire download button resolves cleanly — avoids wasting user clicks and availability scan time.
3. **Strict Availability Budget:** Cap `mode=check` calls to `<= 3.5s` timeout so slow responses never delay other active sources.
4. **Direct Phone Playback:** Keep MediaFire MP4 streams routed directly from the user device (`direct` mode) so VPS bandwidth stays near zero.
5. **Respect Disabled Sources:** Adding this source in the future must remain strictly independent of `TEMPORARILY_DISABLED_SOURCE_SITES`.
