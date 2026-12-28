# AniFam Standby Backup Plan (Disabled)

Status: **DISABLED** (`"anifam"` is listed in `TEMPORARILY_DISABLED_SOURCE_SITES` in `artifacts/api-server/src/routes/anime.ts`).

Do **not** enable AniFam on the live VPS until client-side playback verification succeeds on real mobile devices.

## Verified API Contract (reviewed from `solo12345689/AnyFilm`, live-checked 2026-12-28)
- Base URL: `https://anifam.net/api/v1/app/`
- Required User-Agent: `okhttp/4.12.0`
- Endpoints:
  - `GET home` — returns `spotlight`, `trending`, `latest`, `new_releases`, `top_airing`, `most_popular`, `completed`, `top_movies`, `top10`.
  - `GET search?q=...` — search anime titles.
  - `GET anime/{id}/episodes` — returns `{ data: [{ id, number, title, is_filler, has_sub, has_dub, dub_langs }] }`.
  - `POST episodes/{id}/play` with body `{ "track": "sub" }` — returns `default_audio`, `tracks`, `dub_langs`, `sources[]` (with `qualities[]`, `subtitles[]`, `skip: { intro, outro }`).
  - `POST episodes/{id}/resolve` — resolves indirect embed sources when needed.

## Audio & Arabic Subtitle Findings
- `track: "sub"` delivers **original Japanese audio** (`default_audio: "Japanese"`).
- Newer/popular titles (e.g., *Cyberpunk: Edgerunners 2*) include a separate Arabic WebVTT track (`lang: "ar"`).
- Older/less-popular titles frequently have **0 Arabic subtitles** and require falling back to Anime Nova's existing Arabic subtitle tracks.
- Qualities observed: `1080p`, `720p`, `360p` HLS (`master.m3u8`).
- Built-in `skip.intro` / `skip.outro` timestamps are included when available.

## Why Currently Disabled
- While the metadata API (`anifam.net/api/v1/app/*`) returns `HTTP 200`, the direct HLS & subtitle CDN (`hls.dramahot.top`) returned `HTTP 403` from datacenter/VPS IPs across multiple `User-Agent` and `Referer` combinations.
- Known AniFam media hosts: `anifam`, `zokoanime`, `dramahot`, `shiora`, `embermeadow`, `megaplay`, `laggedduringcutscene`, `anipixcdn`.

## Future Activation Checklist
1. Implement a **client-side** probe on real Android mobile networks (4G / Wi-Fi) against `POST episodes/{id}/play` (`track: "sub"`) + `master.m3u8` + `ar` `.vtt`.
2. Require original Japanese audio (`track: "sub"`), rejecting `dub` / hardsubbed tracks per `src/lib/source-policy.ts`.
3. Only surface AniFam as a fallback source when Arabic subtitles exist (native `ar` `.vtt` or matched external Arabic track).
4. Remove `"anifam"` from `TEMPORARILY_DISABLED_SOURCE_SITES` only after sustained playback & download pass rates are confirmed.
