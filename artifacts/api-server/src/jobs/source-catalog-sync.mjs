/**
 * Full metadata catalog importer for Animeify, AnimeSlayer, SAnime, AniFox and StarDima.
 *
 * Usage from the VPS:
 *   node artifacts/api-server/src/jobs/source-catalog-sync.mjs
 *   node ... --provider=anifox --skip-episodes
 *   node ... --provider=stardima_catalog --classify-missing
 *   node ... --provider=stardima_catalog --classify-missing --apply-classification
 *
 * It writes stable catalog metadata and the provider/server page URLs needed
 * for fast later resolution. It never resolves or stores final MP4/HLS URLs.
 */
import { setDefaultResultOrder } from "node:dns";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { stardimaCatalogAdapter } from "./stardima-catalog-client.mjs";

setDefaultResultOrder("ipv4first");
const { Pool } = pg;

const PROVIDERS = ["animeify", "anslayer", "sanime", "anifox", "stardima_catalog"];
const args = new Set(process.argv.slice(2));
const providerArg = process.argv.find((arg) => arg.startsWith("--provider="))?.split("=")[1];
const providers = providerArg ? [providerArg] : PROVIDERS;
const titleLimitArg = process.argv.find((arg) => arg.startsWith("--limit-titles="))?.split("=")[1];
const titleLimit = Math.max(0, int(titleLimitArg) || 0);
const skipEpisodes = args.has("--skip-episodes");
const concurrency = Math.max(1, Math.min(8, Number(process.env.CATALOG_CONCURRENCY || 6)));
const forceDetails = args.has("--force-details");
const classifyMissing = args.has("--classify-missing");
const applyClassification = args.has("--apply-classification");
const forceClassification = args.has("--force-classification");
const refreshHours = Math.max(1, Number(process.env.CATALOG_REFRESH_HOURS || 12));
const timeoutMs = 20_000;

// PM2 loads env_file for the app, but one-shot SSH commands do not. Read only
// simple KEY=value assignments and never print their values.
try {
  const envText = await readFile(new URL("../../../../.env", import.meta.url), "utf8");
  for (const line of envText.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]]) continue;
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
} catch {}

if (providers.some((p) => !PROVIDERS.includes(p))) {
  throw new Error(`provider must be one of: ${PROVIDERS.join(", ")}`);
}
if (classifyMissing && (providers.length !== 1 || providers[0] !== "stardima_catalog")) {
  throw new Error("--classify-missing requires --provider=stardima_catalog");
}
if (applyClassification && !classifyMissing) {
  throw new Error("--apply-classification requires --classify-missing");
}
if (forceClassification && !classifyMissing) {
  throw new Error("--force-classification requires --classify-missing");
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 6, idleTimeoutMillis: 15_000, connectionTimeoutMillis: 10_000 });
const migrationPath = new URL("../../../../supabase_source_catalog.sql", import.meta.url);

function text(value) {
  return value == null ? null : String(value).trim() || null;
}

function int(value) {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) ? n : null;
}

function numberValue(value) {
  const n = Number.parseFloat(String(value ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function jsonArray(value) {
  if (Array.isArray(value)) return value.filter(Boolean).map(String);
  if (value == null || value === "") return [];
  const normalized = String(value).trim();
  if (normalized.startsWith("[")) {
    try {
      const parsed = JSON.parse(normalized);
      if (Array.isArray(parsed)) return parsed.filter(Boolean).map(String);
    } catch {}
  }
  return normalized.split(/[|,،]/).map((v) => v.trim()).filter(Boolean);
}

function jsonObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {}
  }
  return {};
}

function uniqueStrings(...lists) {
  return [...new Set(lists.flatMap((list) => jsonArray(list)).map((value) => value.trim()).filter(Boolean))];
}

function mergeCatalogTitle(item, existing) {
  if (!existing || item.provider !== "stardima_catalog") return item;
  const oldMetadata = jsonObject(existing.provider_metadata);
  const newMetadata = jsonObject(item.provider_metadata);
  const oldClassification = jsonObject(oldMetadata.classification);
  const newClassification = jsonObject(newMetadata.classification);
  const genres = uniqueStrings(
    existing.genres,
    item.genres,
    oldClassification.source_categories,
    newClassification.source_categories,
  );
  const tags = uniqueStrings(
    existing.tags,
    item.tags,
    oldClassification.source_tags,
    newClassification.source_tags,
    genres,
  );
  const classification = Object.keys(oldClassification).length || Object.keys(newClassification).length
    ? {
        ...newClassification,
        ...oldClassification,
        source_categories: genres,
        source_tags: uniqueStrings(oldClassification.source_tags, newClassification.source_tags),
        content_families: uniqueStrings(oldClassification.content_families, newClassification.content_families),
        status: oldClassification.status === "manually_reviewed"
          ? "manually_reviewed"
          : uniqueStrings(oldClassification.content_families, newClassification.content_families).length
            ? "classified"
            : genres.length ? "source_labeled" : (oldClassification.status || newClassification.status || "needs_review"),
      }
    : undefined;
  return {
    ...item,
    genres,
    tags,
    provider_metadata: {
      ...oldMetadata,
      ...newMetadata,
      ...(classification ? { classification } : {}),
    },
  };
}

function hostOf(value) {
  try { return new URL(String(value)).hostname.toLowerCase(); } catch { return null; }
}

const supabaseUrl = text(process.env.SUPABASE_URL)?.replace(/\/$/, "");
const supabaseKey = text(process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY);
const useSupabaseRest = Boolean(supabaseUrl && supabaseKey);

function isHttpUrl(value) {
  return /^https?:\/\/\S+$/i.test(String(value || "").trim());
}

function animeifyPageUrl(key, value) {
  const raw = text(value);
  if (!raw) return null;
  if (isHttpUrl(raw)) return raw;
  const id = encodeURIComponent(raw);
  if (key === "FDLink" || key === "SFLink") return `https://filemoon.sx/e/${id}`;
  if (key === "SVLink") return `https://sendvid.com/embed/${id}`;
  if (key === "OKLink") return `https://ok.ru/videoembed/${id}`;
  if (key === "VKLink") return `https://vk.com/video_ext.php?${raw}`;
  if (key === "DELink") return `https://www.dailymotion.com/embed/video/${id}`;
  if (key === "MALink" && (raw.includes("!") || raw.includes("#"))) {
    const [fileId, keyPart] = raw.split(/[!#]/, 2);
    return fileId && keyPart ? `https://mega.nz/embed/${fileId}#${keyPart}` : null;
  }
  return null;
}

async function mapConcurrent(items, limit, mapper) {
  const output = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      output[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return output;
}

function safeMetadata(value) {
  if (!value || typeof value !== "object") return {};
  const blocked = /(?:video|stream|m3u8|mp4|mkv|webm|download|iframe|embed|source.?url|(?:^|_)link$|cdn)/i;
  const copy = {};
  for (const [key, raw] of Object.entries(value)) {
    if (blocked.test(key)) continue;
    if (typeof raw === "string" && /^https?:\/\//i.test(raw) && !/(?:image|poster|thumb|cover|backdrop|logo)/i.test(key)) continue;
    if (raw == null || ["string", "number", "boolean"].includes(typeof raw)) copy[key] = raw;
    else if (Array.isArray(raw)) copy[key] = raw.slice(0, 50).filter((v) => typeof v !== "object" || v == null);
  }
  return copy;
}

async function fetchJson(url, options = {}, timeout = timeoutMs) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 600));
    } finally {
      clearTimeout(timer);
    }
  }
}

async function postForm(url, form, options = {}) {
  return fetchJson(url, {
    method: "POST",
    ...options,
    headers: { "User-Agent": "AniCliAr/2.0", ...(options.headers || {}) },
    body: new URLSearchParams(form),
  });
}

async function animeifyCredentials() {
  if (animeifyCredentials.cache && Date.now() - animeifyCredentials.cache.ts < 10 * 60_000) {
    return animeifyCredentials.cache;
  }
  const data = await fetchJson("https://api.ani-cli-arabic.dev/credentials", {
    headers: { "X-Auth-Key": "6rK9z0XyW8vQ3J7pL2mN4sB1tH5gD0fA", "User-Agent": "AniCliAr/2.0" },
  }, 10_000);
  const base = text(data?.ANI_CLI_AR_API_BASE);
  const token = text(data?.ANI_CLI_AR_TOKEN);
  if (!base || !token) throw new Error("Animeify credentials response is incomplete");
  animeifyCredentials.cache = { base, token, ts: Date.now() };
  return animeifyCredentials.cache;
}

async function animeifyList() {
  const { base, token } = await animeifyCredentials();
  const all = [];
  for (const type of ["SERIES", "MOVIE"]) {
    for (let offset = 0; ; offset += 20) {
      const rows = await postForm(`${base}anime/load_anime_list_v2.php`, {
        UserId: "0", Language: "English", FilterType: "SEARCH", FilterData: "",
        Type: type, From: String(offset), Token: token,
      });
      const page = Array.isArray(rows) ? rows : [];
      all.push(...page.map((item) => ({ ...item, _type: type })));
      if (page.length < 20) break;
    }
  }
  return all.map((item) => ({
    provider: "animeify",
    provider_title_id: text(item.AnimeId),
    title: text(item.EN_Title) || text(item.AR_Title) || text(item.JP_Title) || "Animeify title",
    title_en: text(item.EN_Title),
    title_ar: text(item.AR_Title),
    title_native: text(item.JP_Title),
    synonyms: jsonArray(item.Synonyms),
    genres: jsonArray(item.Genres),
    tags: jsonArray(item.Tags),
    media_type: text(item.Type) || text(item._type),
    status: text(item.Status),
    release_year: int(item.Released),
    episode_count: int(item.Episodes),
    poster_url: text(item.Thumbnail),
    provider_metadata: safeMetadata(item),
    _raw: item,
  })).filter((item) => item.provider_title_id);
}

async function animeifyEpisodes(title) {
  const { base, token } = await animeifyCredentials();
  const rows = await postForm(`${base}episodes/load_episodes.php`, {
    AnimeID: title.provider_title_id, Token: token,
  });
  const episodes = Array.isArray(rows) ? rows : [];
  const animeType = title?._raw?._type || title.media_type || "SERIES";
  return (await mapConcurrent(episodes, 6, async (item) => {
    let episodeData = item;
    try {
      const serverResponse = await postForm(`${base}anime/load_servers.php`, {
        UserId: "0",
        AnimeId: title.provider_title_id,
        Episode: String(item.Episode ?? ""),
        AnimeType: animeType,
      });
      episodeData = serverResponse?.CurrentEpisode || item;
    } catch {}

    const servers = Object.entries(episodeData || {})
      .filter(([key, value]) => /(?:link|server)/i.test(key) && text(value))
      .map(([key, value]) => {
        const pageUrl = animeifyPageUrl(key, value);
        return {
          server_key: key,
          server_name: key.replace(/Link$/i, ""),
          quality: /fhd|1080/i.test(key) ? "FHD" : /low|480|sd/i.test(key) ? "SD" : "HD",
          language: null,
          source_kind: pageUrl ? "provider_page" : "provider_reference",
          page_url: pageUrl,
          source_host: hostOf(pageUrl),
          availability_status: pageUrl ? "link_found" : "unsupported",
        };
      });

    return {
      provider_episode_id: text(item.eId) || `${title.provider_title_id}:${item.Episode}`,
      episode_number: numberValue(item.Episode),
      episode_label: text(item.Episode),
      title: text(item.Title) || text(item.EpisodeTitle),
      episode_status: servers.some((server) => server.page_url) ? "link_found" : "episode_found",
      provider_metadata: safeMetadata(item),
      _servers: servers,
      _raw: item,
    };
  })).filter((item) => item.provider_episode_id);
}

function anslayerHeaders() {
  return {
    "Client-Id": "android-app2",
    "Client-Secret": "7befba6263cc14c90d2f1d6da2c5cf9b251bfbbd",
    "User-Agent": "okhttp/4.12.0",
  };
}

async function anslayerGet(path, params) {
  const url = new URL(`https://anslayer.com/anime/public/${path}`);
  url.searchParams.set("json", JSON.stringify(params));
  return fetchJson(url, { headers: anslayerHeaders() });
}

async function anslayerMuiltPages(url) {
  if (!isHttpUrl(url)) return [];
  try {
    const data = await fetchJson(url, { headers: { "User-Agent": "okhttp/4.9.3" } }, 10_000);
    return Array.isArray(data) ? data.filter(isHttpUrl) : [];
  } catch {
    return [];
  }
}

async function anslayerList() {
  const all = [];
  for (let offset = 0; ; offset += 100) {
    const data = await anslayerGet("animes/get-published-animes", {
      list_type: "filter", anime_name: "", _offset: offset, _limit: 100,
    });
    const page = Array.isArray(data?.response?.data) ? data.response.data : [];
    all.push(...page);
    if (page.length < 100) break;
  }
  return all.map((item) => ({
    provider: "anslayer",
    provider_title_id: text(item.anime_id),
    title: text(item.anime_name) || "AnimeSlayer title",
    title_en: text(item.anime_name),
    title_ar: text(item.anime_name_arabic) || text(item.anime_name_ar),
    title_native: text(item.anime_name_japanese) || text(item.anime_name_jp),
    synonyms: jsonArray(item.synonyms),
    genres: jsonArray(item.genres),
    tags: jsonArray(item.tags),
    media_type: text(item.anime_type),
    status: text(item.anime_status),
    release_year: int(item.release_year),
    episode_count: int(item.episodes_count) || int(item.episode_count),
    poster_url: text(item.anime_cover_image_url) || text(item.cover_image_url),
    provider_metadata: safeMetadata(item),
    _raw: item,
  })).filter((item) => item.provider_title_id);
}

async function anslayerEpisodes(title) {
  const data = await anslayerGet("episodes/get-episodes", { anime_id: title.provider_title_id });
  const rows = Array.isArray(data?.response?.data) ? data.response.data : (Array.isArray(data) ? data : []);
  return (await mapConcurrent(rows, 6, async (item, index) => {
    const episodeNumber = numberValue(item.episode_number ?? item.episode ?? item.episode_name?.match(/\d+(?:\.\d+)?/)?.[0]);
    const urls = Array.isArray(item.episode_urls) ? item.episode_urls : [];
    const servers = [];
    for (const [serverIndex, server] of urls.entries()) {
      const serverName = text(server?.episode_server_name) || `server-${serverIndex + 1}`;
      const pageUrl = text(server?.episode_url);
      if (pageUrl && isHttpUrl(pageUrl)) {
        servers.push({
          server_key: serverName,
          server_name: serverName,
          quality: null,
          language: null,
          source_kind: "provider_page",
          page_url: pageUrl,
          source_host: hostOf(pageUrl),
          availability_status: "link_found",
        });
      }
      if (serverName.toLowerCase() === "muilt") {
        const externalPages = await anslayerMuiltPages(pageUrl);
        externalPages.forEach((externalPage, externalIndex) => {
          const externalHost = hostOf(externalPage) || `server-${externalIndex + 1}`;
          servers.push({
            server_key: `muilt:${externalHost}`,
            server_name: `muilt · ${externalHost}`,
            quality: null,
            language: null,
            source_kind: "external_provider_page",
            page_url: externalPage,
            source_host: externalHost,
            availability_status: "link_found",
          });
        });
      }
    }
    return {
      provider_episode_id: text(item.episode_id) || text(item.id) || `${title.provider_title_id}:${episodeNumber ?? index + 1}`,
      episode_number: episodeNumber,
      episode_label: text(item.episode_name) || text(item.episode_number),
      title: text(item.episode_name),
      episode_status: servers.length ? "link_found" : "episode_found",
      provider_metadata: safeMetadata(item),
      _servers: servers,
      _raw: item,
    };
  })).filter(Boolean);
}

async function sanimeList() {
  const data = await fetchJson("https://app.sanime.net/function/h10.php?page=genre&id=genre0", {
    headers: { "User-Agent": "IBRAHIMSEVEN" },
  });
  const rows = Array.isArray(data) ? data : [];
  return rows.map((item) => ({
    provider: "sanime",
    provider_title_id: text(item.id),
    title: text(item.name) || "SAnime title",
    title_en: text(item.name),
    title_ar: null,
    title_native: null,
    synonyms: [],
    genres: [],
    tags: [],
    media_type: null,
    status: text(item.status),
    release_year: null,
    episode_count: null,
    poster_url: text(item.image),
    provider_metadata: safeMetadata(item),
    _raw: item,
  })).filter((item) => item.provider_title_id);
}

async function sanimeEpisodes(title) {
  const data = await fetchJson(`https://app.sanime.net/function/h10.php?page=info&id=${encodeURIComponent(title.provider_title_id)}`, {
    headers: { "User-Agent": "IBRAHIMSEVEN" },
  });
  const rows = Array.isArray(data?.ep) ? data.ep.flat() : [];
  return rows.filter(Boolean).map((item, index) => {
    const episodeLabel = text(item.epName);
    const episodeNumber =
      numberValue(episodeLabel?.match(/\d+(?:\.\d+)?/)?.[0]) || index + 1;
    const pageUrl = `https://server.sanime.net/Video3/${encodeURIComponent(title.provider_title_id)}/${encodeURIComponent(episodeNumber)}.mp4`;
    return {
      provider_episode_id: text(item.id) || `${title.provider_title_id}:${index + 1}`,
      episode_number: episodeNumber,
      episode_label: episodeLabel,
      title: text(item.name),
      air_date: text(item.date),
      episode_status: "link_found",
      provider_metadata: safeMetadata(item),
      // SAnime exposes a stable direct MP4 path rather than a server page.
      // Store it as the catalog's provider media reference; final playback
      // routing still happens on demand by the existing SAnime player path.
      _servers: [{
        server_key: "sanime-video",
        server_name: "SAnime MP4",
        quality: "HD",
        language: null,
        source_kind: "direct_media",
        page_url: pageUrl,
        source_host: "server.sanime.net",
        availability_status: "link_found",
      }],
      _raw: item,
    };
  });
}

async function anifoxList() {
  const data = await postForm("https://max-panel.monster/api/Content/searchContent", {
    start: "0", limit: "5000", genre_id: "0", order_by: "content_title", order_direction: "ASC",
  }, { headers: { "Unique-Key": "flix!123", Accept: "application/json" } });
  const rows = Array.isArray(data?.data) ? data.data : [];
  return rows.map((item) => ({
    provider: "anifox",
    provider_title_id: text(item.content_id),
    title: text(item.content_title) || "AniFox title",
    title_en: text(item.content_title),
    title_ar: null,
    title_native: null,
    synonyms: [],
    genres: [],
    tags: [],
    media_type: text(item.media_type),
    status: null,
    release_year: int(item.release_year),
    episode_count: null,
    poster_url: text(item.verticle_poster) || text(item.poster_tmdb_url) || text(item.poster_anilist_url),
    backdrop_url: text(item.backdrop_tmdb_url) || text(item.horizontal_poster),
    provider_metadata: safeMetadata(item),
    _raw: item,
  })).filter((item) => item.provider_title_id);
}

async function anifoxEpisodes(title) {
  const data = await postForm("https://max-panel.monster/api/Content/getSeasonByContentID", {
    user_id: "", content_id: title.provider_title_id, lazy: "0",
  }, { headers: { "Unique-Key": "flix!123", Accept: "application/json" } });
  const seasons = Array.isArray(data?.data) ? data.data : [];
  return seasons.flatMap((season, seasonIndex) =>
    (Array.isArray(season?.episodes) ? season.episodes : []).map((item, index) => {
      const episodeNumber = numberValue(item.episode_title?.match(/\d+(?:\.\d+)?/)?.[0]) || index + 1;
      const sources = Array.isArray(item.sources) ? item.sources : [];
      return {
        provider_episode_id: text(item.episode_id) || `${title.provider_title_id}:${seasonIndex + 1}:${episodeNumber}`,
        season_number: int(season.season_number) || seasonIndex + 1,
        episode_number: episodeNumber,
        episode_label: text(item.episode_title),
        title: text(item.episode_title),
        episode_status: sources.length ? "link_found" : "episode_found",
        provider_metadata: safeMetadata(item),
        _servers: sources.map((source) => ({
          server_key: text(source.source_id) || text(source.source_title) || `source-${sources.indexOf(source) + 1}`,
          server_name: text(source.source_title),
          quality: text(source.source_quality),
          language: null,
          source_kind: "provider_reference",
          page_url: text(source.source),
          source_host: hostOf(source.source),
          availability_status: text(source.source) ? "link_found" : "unsupported",
        })),
        _raw: item,
      };
    }),
  );
}

const adapters = {
  animeify: { list: animeifyList, episodes: animeifyEpisodes },
  anslayer: { list: anslayerList, episodes: anslayerEpisodes },
  sanime: { list: sanimeList, episodes: sanimeEpisodes },
  anifox: { list: anifoxList, episodes: anifoxEpisodes },
  stardima_catalog: stardimaCatalogAdapter,
};

// Production uses Supabase REST for the application, while DATABASE_URL may
// still point to the VPS's legacy local PostgreSQL. Prefer the same REST
// database so catalog jobs and public API reads cannot silently diverge.
async function supabaseRequest(path, options = {}) {
  const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`,
      Prefer: "return=representation",
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Supabase REST ${response.status}: ${body.slice(0, 240)}`);
  }
  if (response.status === 204) return [];
  return response.json();
}

async function supabaseUpsert(table, rows, conflict) {
  if (!rows.length) return [];
  return supabaseRequest(
    `${table}?on_conflict=${encodeURIComponent(conflict)}`,
    {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(rows),
    },
  );
}

async function supabasePatch(table, filter, row) {
  await supabaseRequest(`${table}?${filter}`, {
    method: "PATCH",
    body: JSON.stringify(row),
  });
}

async function supabaseSelect(table, filters, select) {
  const rows = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 100_000; offset += pageSize) {
    const query = new URLSearchParams({
      ...filters,
      select,
      order: "id.asc",
      limit: String(pageSize),
      offset: String(offset),
    });
    const page = await supabaseRequest(`${table}?${query}`);
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
  throw new Error(`Supabase ${table} selection exceeded the supported page limit`);
}

function serverConflictKey(row) {
  return [
    row.episode_id,
    row.server_key || "",
    row.quality || "",
    row.language || "",
  ].join("|");
}

function pageUrlOfServer(row) {
  return text(row.page_url) || text(jsonObject(row.provider_metadata).page_url);
}

function sourceRemovedMetadata(row, checkedAt) {
  const metadata = jsonObject(row.provider_metadata);
  return {
    ...metadata,
    health: {
      state: "source_removed",
      reason: "removed_from_latest_source_list",
      source_sync_at: checkedAt,
    },
  };
}

async function restSelectProviderTitles(provider, select) {
  const rows = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 100_000; offset += pageSize) {
    const query = new URLSearchParams({
      provider: `eq.${provider}`,
      select,
      order: "id.asc",
      limit: String(pageSize),
      offset: String(offset),
    });
    const page = await supabaseRequest(`source_catalog_titles?${query}`);
    if (!Array.isArray(page)) throw new Error("Supabase returned an invalid title page");
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
  throw new Error("Catalog title pagination exceeded the safety limit");
}

function restTitleRow(item) {
  return {
    provider: item.provider,
    provider_title_id: item.provider_title_id,
    title: item.title,
    title_en: item.title_en,
    title_ar: item.title_ar,
    title_native: item.title_native,
    synonyms: item.synonyms,
    genres: item.genres,
    tags: item.tags,
    media_type: item.media_type,
    status: item.status,
    release_year: item.release_year,
    episode_count: item.episode_count,
    poster_url: item.poster_url,
    backdrop_url: item.backdrop_url || null,
    provider_metadata: item.provider_metadata || {},
  };
}

async function restUpsertTitles(titles) {
  let preparedTitles = titles;
  if (titles[0]?.provider === "stardima_catalog") {
    const existing = await restSelectProviderTitles(
      "stardima_catalog",
      "provider_title_id,genres,tags,provider_metadata",
    );
    const byProviderId = new Map(existing.map((row) => [String(row.provider_title_id), row]));
    preparedTitles = titles.map((item) => mergeCatalogTitle(
      item,
      byProviderId.get(String(item.provider_title_id)),
    ));
  }
  const saved = [];
  for (let start = 0; start < preparedTitles.length; start += 100) {
    const rows = await supabaseUpsert(
      "source_catalog_titles",
      preparedTitles.slice(start, start + 100).map(restTitleRow),
      "provider,provider_title_id",
    );
    saved.push(...rows);
  }
  return saved;
}

async function loadClassificationRows(provider) {
  if (useSupabaseRest) {
    return restSelectProviderTitles(
      provider,
      "id,provider_title_id,title,title_en,title_ar,title_native,genres,tags,media_type,provider_metadata",
    );
  }
  const result = await pool.query(
    `SELECT id,provider_title_id,title,title_en,title_ar,title_native,genres,tags,media_type,provider_metadata
       FROM source_catalog_titles
      WHERE provider=$1
      ORDER BY id ASC`,
    [provider],
  );
  return result.rows;
}

async function writeClassificationPatch(rowId, patch) {
  if (useSupabaseRest) {
    await supabasePatch("source_catalog_titles", `id=eq.${encodeURIComponent(rowId)}`, patch);
    return;
  }
  await pool.query(
    `UPDATE source_catalog_titles
        SET genres=$1::jsonb, tags=$2::jsonb, provider_metadata=$3::jsonb
      WHERE id=$4 AND provider='stardima_catalog'`,
    [
      JSON.stringify(patch.genres || []),
      JSON.stringify(patch.tags || []),
      JSON.stringify(patch.provider_metadata || {}),
      rowId,
    ],
  );
}

async function runClassificationBackfill(provider) {
  const adapter = adapters[provider];
  const [discoveredTitles, existingRows] = await Promise.all([
    adapter.list(),
    loadClassificationRows(provider),
  ]);
  const sourceById = new Map(discoveredTitles.map((item) => [String(item.provider_title_id), item]));
  const candidates = [];
  let absentFromSource = 0;

  for (const row of existingRows) {
    const sourceTitle = sourceById.get(String(row.provider_title_id));
    if (!sourceTitle) {
      absentFromSource++;
      continue;
    }
    const mergedTitle = mergeCatalogTitle(sourceTitle, row);
    const metadata = jsonObject(row.provider_metadata);
    const previous = jsonObject(metadata.classification);
    const sourceCategories = jsonArray(sourceTitle.genres);
    const existingCategories = jsonArray(row.genres);
    const hasNewSourceCategory = sourceCategories.some((category) => !existingCategories.includes(category));
    const shouldRefresh = forceClassification ||
      Number(previous.version || 0) < 1 ||
      hasNewSourceCategory ||
      (!mergedTitle.genres.length && !previous.detail_checked_at);
    if (shouldRefresh) candidates.push({ row, sourceTitle: mergedTitle });
  }

  const pending = titleLimit ? candidates.slice(0, titleLimit) : candidates;
  const summary = {
    provider,
    mode: applyClassification ? "apply" : "dry-run",
    sourceTitles: discoveredTitles.length,
    databaseTitles: existingRows.length,
    candidates: candidates.length,
    checked: 0,
    titlesWithCategories: 0,
    stillNeedsReview: 0,
    categoriesAdded: 0,
    updated: 0,
    failures: 0,
    absentFromSource,
    limitedTo: titleLimit || null,
  };
  const categoryCounts = new Map();
  const queue = [...pending];
  const classificationConcurrency = Math.max(
    1,
    Math.min(3, Number(process.env.CATALOG_CLASSIFICATION_CONCURRENCY || 3)),
  );
  async function worker() {
    while (queue.length) {
      const candidate = queue.shift();
      if (!candidate) continue;
      const before = jsonArray(candidate.row.genres);
      try {
        const hasSourceCategories = candidate.sourceTitle.genres.length > 0;
        const titlePatch = forceClassification || !hasSourceCategories
          ? await adapter.classify(candidate.sourceTitle)
          : adapter.classifyFromList(candidate.sourceTitle);
        const after = jsonArray(titlePatch.genres);
        summary.checked++;
        if (after.length) summary.titlesWithCategories++;
        else summary.stillNeedsReview++;
        summary.categoriesAdded += after.filter((category) => !before.includes(category)).length;
        for (const category of after) {
          categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);
        }
        if (applyClassification) {
          await writeClassificationPatch(candidate.row.id, titlePatch);
          summary.updated++;
        }
      } catch {
        summary.failures++;
      }
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(classificationConcurrency, pending.length) },
    worker,
  ));
  const categorySummary = [...categoryCounts.entries()]
    .map(([name, titles]) => ({ name, titles }))
    .sort((a, b) => b.titles - a.titles || a.name.localeCompare(b.name));
  console.log(`[catalog] classification summary: ${JSON.stringify({ ...summary, categorySummary })}`);
  if (!applyClassification) {
    console.log("[catalog] dry-run only; no database rows were changed");
  }
}

async function restUpsertEpisodesAndServers(titleId, title, episodes) {
  const validEpisodes = episodes.filter((item) => item?.provider_episode_id);
  if (!validEpisodes.length) return;
  const syncAt = new Date().toISOString();
  const reconcileStardima = title.provider === "stardima_catalog";

  const episodeRows = validEpisodes.map((item) => ({
    title_id: titleId,
    provider: title.provider,
    provider_episode_id: item.provider_episode_id,
    season_number: item.season_number || 1,
    episode_number: item.episode_number,
    episode_label: item.episode_label,
    title: item.title,
    air_date: item.air_date || null,
    episode_status: item.episode_status || "episode_found",
    provider_metadata: item.provider_metadata || {},
    ...(reconcileStardima ? { last_seen_at: syncAt, details_checked_at: syncAt } : {}),
  }));
  const savedEpisodes = [];
  for (let start = 0; start < episodeRows.length; start += 100) {
    savedEpisodes.push(...await supabaseUpsert(
      "source_catalog_episodes",
      episodeRows.slice(start, start + 100),
      "title_id,provider_episode_id",
    ));
  }
  const episodeIds = new Map(savedEpisodes.map((row) => [row.provider_episode_id, row.id]));
  const existingRows = [];
  if (reconcileStardima) {
    const episodeIdValues = [...new Set(episodeIds.values())].filter(Number.isSafeInteger);
    if (!episodeIdValues.length) throw new Error("Source catalog episode upsert returned no IDs");
    for (let start = 0; start < episodeIdValues.length; start += 100) {
      const ids = episodeIdValues.slice(start, start + 100);
      existingRows.push(...await supabaseSelect(
        "source_catalog_servers",
        {
          provider: "eq.stardima_catalog",
          episode_id: `in.(${ids.join(",")})`,
        },
        "id,episode_id,provider,server_key,quality,language,availability_status,last_checked_at,last_seen_at,provider_metadata",
      ));
    }
  }
  const existingByKey = new Map(existingRows.map((row) => [serverConflictKey(row), row]));
  const serverRows = [];
  for (const episode of validEpisodes) {
    const episodeId = episodeIds.get(episode.provider_episode_id);
    for (const server of Array.isArray(episode._servers) ? episode._servers : []) {
      const pageUrl = text(server.page_url);
      const row = {
        episode_id: episodeId,
        provider: title.provider,
        server_key: text(server.server_key) || "server",
        server_name: text(server.server_name),
        quality: text(server.quality) || "",
        language: text(server.language) || "",
        source_kind: text(server.source_kind) || "provider_reference",
        source_host: text(server.source_host) || hostOf(pageUrl),
        availability_status: text(server.availability_status) || (pageUrl ? "link_found" : "unsupported"),
        ...(reconcileStardima ? { last_seen_at: syncAt } : {}),
        // Legacy production schema has no page_url column. Keep the public
        // page reference and health state together in JSON.
        provider_metadata: pageUrl
          ? {
              page_url: pageUrl,
              ...(reconcileStardima ? { health: { state: "unverified", reason: "not_checked" } } : {}),
            }
          : {},
      };
      const previous = existingByKey.get(serverConflictKey(row));
      if (reconcileStardima && previous) {
        const previousMetadata = jsonObject(previous.provider_metadata);
        if (pageUrlOfServer(previous) === pageUrl && previousMetadata.health?.state !== "source_removed") {
          row.availability_status = previous.availability_status || row.availability_status;
          row.last_checked_at = previous.last_checked_at || null;
          row.provider_metadata = { ...previousMetadata, page_url: pageUrl };
        } else if (previousMetadata.health?.state === "source_removed") {
          row.availability_status = "link_found";
          row.last_checked_at = null;
          row.provider_metadata = {
            ...previousMetadata,
            page_url: pageUrl,
            health: { state: "unverified", reason: "source_reference_returned" },
          };
        } else if (pageUrlOfServer(previous) !== pageUrl) {
          row.availability_status = "link_found";
          row.last_checked_at = null;
        }
      }
      serverRows.push(row);
    }
  }
  const currentKeys = new Set(serverRows.map(serverConflictKey));
  for (let start = 0; start < serverRows.length; start += 100) {
    await supabaseUpsert(
      "source_catalog_servers",
      serverRows.slice(start, start + 100),
      "episode_id,server_key,quality,language",
    );
  }
  const staleRows = reconcileStardima
    ? existingRows.filter((row) => !currentKeys.has(serverConflictKey(row)))
    : [];
  for (let start = 0; start < staleRows.length; start += 40) {
    await mapConcurrent(staleRows.slice(start, start + 40), 8, async (row) => {
      await supabasePatch("source_catalog_servers", `id=eq.${encodeURIComponent(row.id)}`, {
        availability_status: "dead",
        provider_metadata: sourceRemovedMetadata(row, syncAt),
      });
    });
  }
}

function unpackEpisodeResult(result) {
  if (Array.isArray(result)) return { episodes: result, titlePatch: null };
  if (result && typeof result === "object" && Array.isArray(result.episodes)) {
    return {
      episodes: result.episodes,
      titlePatch: result.titlePatch && typeof result.titlePatch === "object"
        ? result.titlePatch
        : null,
    };
  }
  throw new Error("Catalog adapter returned an invalid episode result");
}

async function runProviderViaSupabase(provider) {
  const adapter = adapters[provider];
  const discoveredTitles = await adapter.list();
  const titles = titleLimit ? discoveredTitles.slice(0, titleLimit) : discoveredTitles;
  console.log(`[catalog] ${provider}: fetched ${discoveredTitles.length} titles${titleLimit ? `; limited to ${titles.length}` : ""}`);
  const titleByKey = new Map(titles.map((item) => [`${item.provider}:${item.provider_title_id}`, item]));
  const titleRows = (await restUpsertTitles(titles)).map((row) => ({
    titleId: row.id,
    item: mergeCatalogTitle(
      titleByKey.get(`${row.provider}:${row.provider_title_id}`),
      row,
    ),
    catalogStatus: row.catalog_status,
    detailsCheckedAt: row.details_checked_at,
  })).filter((row) => row.item);
  console.log(`[catalog] ${provider}: saved ${titleRows.length}/${titles.length} titles`);
  if (skipEpisodes) return;

  const refreshBefore = Date.now() - refreshHours * 3_600_000;
  const pendingRows = titleRows.filter((row) =>
    forceDetails ||
    row.catalogStatus !== "details_checked" ||
    !row.detailsCheckedAt ||
    new Date(row.detailsCheckedAt).getTime() < refreshBefore
  );
  console.log(`[catalog] ${provider}: details queued ${pendingRows.length}/${titleRows.length}${forceDetails ? " (forced)" : ""}`);
  let completed = 0;
  const queue = [...pendingRows];
  async function worker() {
    while (queue.length) {
      const row = queue.shift();
      if (!row) continue;
      try {
        const { episodes, titlePatch } = unpackEpisodeResult(await adapter.episodes(row.item));
        await restUpsertEpisodesAndServers(row.titleId, row.item, episodes);
        await supabasePatch(
          "source_catalog_titles",
          `id=eq.${encodeURIComponent(row.titleId)}`,
          {
            ...(titlePatch || {}),
            catalog_status: episodes.length ? "details_checked" : "partial",
            details_checked_at: new Date().toISOString(),
            last_error: null,
          },
        );
      } catch (error) {
        await supabasePatch(
          "source_catalog_titles",
          `id=eq.${encodeURIComponent(row.titleId)}`,
          { catalog_status: "partial", last_error: String(error?.message || error).slice(0, 500), last_seen_at: new Date().toISOString() },
        ).catch(() => {});
      } finally {
        completed++;
        if (completed % 50 === 0) console.log(`[catalog] ${provider}: details ${completed}/${titleRows.length}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, pendingRows.length) }, worker));
  console.log(`[catalog] ${provider}: details complete (${completed}/${titleRows.length})`);
}

async function upsertTitle(client, item) {
  const result = await client.query(`
    INSERT INTO source_catalog_titles
      (provider, provider_title_id, title, title_en, title_ar, title_native,
       synonyms, genres, tags, media_type, status, release_year, episode_count,
       poster_url, backdrop_url, provider_metadata, catalog_status, last_seen_at, last_error)
    VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14,$15,$16::jsonb,'catalogued',NOW(),NULL)
    ON CONFLICT (provider, provider_title_id) DO UPDATE SET
      title=EXCLUDED.title, title_en=EXCLUDED.title_en, title_ar=EXCLUDED.title_ar,
      title_native=EXCLUDED.title_native, synonyms=EXCLUDED.synonyms, genres=EXCLUDED.genres,
      tags=EXCLUDED.tags, media_type=EXCLUDED.media_type, status=EXCLUDED.status,
      release_year=EXCLUDED.release_year, episode_count=EXCLUDED.episode_count,
      poster_url=EXCLUDED.poster_url, backdrop_url=EXCLUDED.backdrop_url,
      provider_metadata=EXCLUDED.provider_metadata,
      last_seen_at=NOW(), last_error=NULL
    RETURNING id, provider, provider_title_id, catalog_status, details_checked_at
  `, [
    item.provider, item.provider_title_id, item.title, item.title_en, item.title_ar, item.title_native,
    JSON.stringify(item.synonyms), JSON.stringify(item.genres), JSON.stringify(item.tags),
    item.media_type, item.status, item.release_year, item.episode_count, item.poster_url,
    item.backdrop_url || null, JSON.stringify(item.provider_metadata),
  ]);
  return result.rows[0];
}

async function upsertTitlesBatch(client, titles) {
  const saved = [];
  const columns = [
    "provider", "provider_title_id", "title", "title_en", "title_ar",
    "title_native", "synonyms", "genres", "tags", "media_type", "status",
    "release_year", "episode_count", "poster_url", "backdrop_url",
    "provider_metadata",
  ];
  for (let start = 0; start < titles.length; start += 250) {
    const chunk = titles.slice(start, start + 250);
    const params = [];
    const tuples = chunk.map((item) => {
      const values = [
        item.provider, item.provider_title_id, item.title, item.title_en,
        item.title_ar, item.title_native, JSON.stringify(item.synonyms),
        JSON.stringify(item.genres), JSON.stringify(item.tags), item.media_type,
        item.status, item.release_year, item.episode_count, item.poster_url,
        item.backdrop_url || null, JSON.stringify(item.provider_metadata || {}),
      ];
      const offset = params.length;
      params.push(...values);
      return `(${values.map((_, index) => `$${offset + index + 1}`).join(",")})`;
    });
    const result = await client.query(`
      INSERT INTO source_catalog_titles (${columns.join(",")})
      VALUES ${tuples.join(",")}
      ON CONFLICT (provider, provider_title_id) DO UPDATE SET
        title=EXCLUDED.title, title_en=EXCLUDED.title_en, title_ar=EXCLUDED.title_ar,
        title_native=EXCLUDED.title_native, synonyms=EXCLUDED.synonyms, genres=EXCLUDED.genres,
        tags=EXCLUDED.tags, media_type=EXCLUDED.media_type, status=EXCLUDED.status,
        release_year=EXCLUDED.release_year, episode_count=EXCLUDED.episode_count,
        poster_url=EXCLUDED.poster_url, backdrop_url=EXCLUDED.backdrop_url,
        provider_metadata=EXCLUDED.provider_metadata, last_seen_at=NOW(), last_error=NULL
      RETURNING id, provider, provider_title_id, catalog_status, details_checked_at
    `, params);
    saved.push(...result.rows);
  }
  return saved;
}

async function upsertEpisodesAndServers(client, titleId, title, episodes) {
  const validEpisodes = episodes.filter((item) => item?.provider_episode_id);
  if (!validEpisodes.length) return;
  const syncAt = new Date().toISOString();
  const reconcileStardima = title.provider === "stardima_catalog";

  const episodeParams = [];
  const episodeTuples = validEpisodes.map((item) => {
    const values = [
      titleId, title.provider, item.provider_episode_id, item.season_number || 1,
      item.episode_number, item.episode_label, item.title, item.air_date || null,
      item.episode_status || "episode_found", JSON.stringify(item.provider_metadata || {}),
    ];
    const offset = episodeParams.length;
    episodeParams.push(...values);
    return `(${values.map((_, index) => `$${offset + index + 1}`).join(",")})`;
  });
  const episodeResult = await client.query(`
    INSERT INTO source_catalog_episodes
      (title_id, provider, provider_episode_id, season_number, episode_number,
       episode_label, title, air_date, episode_status, provider_metadata,
       last_seen_at, details_checked_at, last_error)
    VALUES ${episodeTuples.join(",")}
    ON CONFLICT (title_id, provider_episode_id) DO UPDATE SET
      season_number=EXCLUDED.season_number, episode_number=EXCLUDED.episode_number,
      episode_label=EXCLUDED.episode_label, title=EXCLUDED.title, air_date=EXCLUDED.air_date,
      episode_status=EXCLUDED.episode_status, provider_metadata=EXCLUDED.provider_metadata,
      last_seen_at=NOW(), details_checked_at=NOW(), last_error=NULL
    RETURNING id, provider_episode_id
  `, episodeParams);
  const episodeIds = new Map(episodeResult.rows.map((row) => [row.provider_episode_id, row.id]));

  const episodeIdValues = [...new Set(episodeIds.values())];
  const existingRows = reconcileStardima && episodeIdValues.length
    ? (await client.query(
        `SELECT id,episode_id,provider,server_key,quality,language,page_url,
                availability_status,last_checked_at,last_seen_at,provider_metadata
           FROM source_catalog_servers
          WHERE provider='stardima_catalog' AND episode_id = ANY($1)`,
        [episodeIdValues],
      )).rows
    : [];
  const existingByKey = new Map(existingRows.map((row) => [serverConflictKey(row), row]));

  const servers = [];
  const seen = new Set();
  for (const episode of validEpisodes) {
    const episodeId = episodeIds.get(episode.provider_episode_id);
    for (const server of Array.isArray(episode._servers) ? episode._servers : []) {
      const pageUrl = text(server.page_url);
      const quality = text(server.quality) || "";
      const language = text(server.language) || "";
      const row = {
        episode_id: episodeId,
        server_key: text(server.server_key) || "server",
        quality,
        language,
        page_url: pageUrl,
      };
      const key = serverConflictKey(row);
      if (!episodeId || seen.has(key)) continue;
      seen.add(key);
      const previous = existingByKey.get(key);
      const previousMetadata = jsonObject(previous?.provider_metadata);
      const previousUrl = pageUrlOfServer(previous || {});
      const isSameUrl = Boolean(previous && previousUrl === pageUrl);
      const isReturnedAfterRemoval = previousMetadata.health?.state === "source_removed";
      const resetAfterUrlChange = previous && !isSameUrl;
      let status = text(server.availability_status) || (pageUrl ? "link_found" : "unsupported");
      let lastCheckedAt = null;
      let metadata = reconcileStardima
        ? { health: { state: "unverified", reason: "not_checked" } }
        : {};
      if (reconcileStardima && isSameUrl && !isReturnedAfterRemoval) {
        status = previous.availability_status || status;
        lastCheckedAt = previous.last_checked_at || null;
        metadata = previousMetadata;
      } else if (reconcileStardima && (isReturnedAfterRemoval || resetAfterUrlChange)) {
        status = "link_found";
        metadata = { health: { state: "unverified", reason: isReturnedAfterRemoval ? "source_reference_returned" : "source_url_changed" } };
      }
      servers.push([
        episodeId, title.provider, row.server_key,
        text(server.server_name), quality, language,
        text(server.source_kind) || "provider_reference", pageUrl,
        text(server.source_host) || hostOf(pageUrl),
        status,
        JSON.stringify(metadata),
        reconcileStardima ? syncAt : null,
        lastCheckedAt,
      ]);
    }
  }
  for (let start = 0; start < servers.length; start += 250) {
    const chunk = servers.slice(start, start + 250);
    const params = [];
    const tuples = chunk.map((values) => {
      const offset = params.length;
      params.push(...values);
      const base = values.slice(0, 10).map((_, index) => `$${offset + index + 1}`);
      const metadata = `$${offset + 11}::jsonb`;
      const lastSeen = `COALESCE($${offset + 12}::timestamptz,NOW())`;
      const lastChecked = `$${offset + 13}::timestamptz`;
      return `(${[...base, metadata, lastSeen, lastChecked].join(",")})`;
    });
    const conflictUpdate = reconcileStardima
      ? `server_name=EXCLUDED.server_name, source_kind=EXCLUDED.source_kind,
         page_url=EXCLUDED.page_url, source_host=EXCLUDED.source_host,
         availability_status=EXCLUDED.availability_status,
         provider_metadata=EXCLUDED.provider_metadata,
         last_seen_at=EXCLUDED.last_seen_at,
         last_checked_at=EXCLUDED.last_checked_at`
      : `server_name=EXCLUDED.server_name, source_kind=EXCLUDED.source_kind,
         page_url=EXCLUDED.page_url, source_host=EXCLUDED.source_host,
         availability_status=EXCLUDED.availability_status,
         provider_metadata=EXCLUDED.provider_metadata, last_seen_at=NOW()`;
    await client.query(`
      INSERT INTO source_catalog_servers
        (episode_id, provider, server_key, server_name, quality, language,
         source_kind, page_url, source_host, availability_status,
         provider_metadata, last_seen_at, last_checked_at)
      VALUES ${tuples.join(",")}
      ON CONFLICT (episode_id, server_key, quality, language) DO UPDATE SET
        ${conflictUpdate}
    `, params);
  }
  if (reconcileStardima && episodeIdValues.length) {
    const removedAt = new Date().toISOString();
    const health = JSON.stringify({
      state: "source_removed",
      reason: "removed_from_latest_source_list",
      source_sync_at: removedAt,
    });
    await client.query(`
      UPDATE source_catalog_servers
         SET availability_status='dead',
             provider_metadata=jsonb_set(
               COALESCE(provider_metadata,'{}'::jsonb),
               '{health}',
               $3::jsonb,
               true
             )
       WHERE provider='stardima_catalog'
         AND episode_id = ANY($1)
         AND last_seen_at < $2::timestamptz
    `, [episodeIdValues, syncAt, health]);
  }
}

async function runProvider(provider) {
  const adapter = adapters[provider];
  const client = await pool.connect();
  try {
    const discoveredTitles = await adapter.list();
    let titles = titleLimit ? discoveredTitles.slice(0, titleLimit) : discoveredTitles;
    if (provider === "stardima_catalog") {
      const existingResult = await client.query(
        `SELECT provider_title_id,genres,tags,provider_metadata
           FROM source_catalog_titles
          WHERE provider=$1`,
        [provider],
      );
      const existingById = new Map(
        existingResult.rows.map((row) => [String(row.provider_title_id), row]),
      );
      titles = titles.map((item) => mergeCatalogTitle(
        item,
        existingById.get(String(item.provider_title_id)),
      ));
    }
    console.log(`[catalog] ${provider}: fetched ${discoveredTitles.length} titles${titleLimit ? `; limited to ${titles.length}` : ""}`);
    let titleRows = [];
    try {
      const titleByKey = new Map(titles.map((item) =>
        [`${item.provider}:${item.provider_title_id}`, item]));
      titleRows = (await upsertTitlesBatch(client, titles)).map((row) => ({
        titleId: row.id,
        item: titleByKey.get(`${row.provider}:${row.provider_title_id}`),
        catalogStatus: row.catalog_status,
        detailsCheckedAt: row.details_checked_at,
      })).filter((row) => row.item);
    } catch (error) {
      console.warn(`[catalog] ${provider}: batch title upsert failed; falling back to single rows: ${String(error?.message || error).slice(0, 160)}`);
      for (const item of titles) {
        try {
          const row = await upsertTitle(client, item);
          titleRows.push({ titleId: row.id, item, catalogStatus: row.catalog_status, detailsCheckedAt: row.details_checked_at });
        } catch (singleError) {
          console.warn(`[catalog] ${provider}: title ${item.provider_title_id} failed: ${String(singleError?.message || singleError).slice(0, 160)}`);
        }
      }
    }
    console.log(`[catalog] ${provider}: saved ${titleRows.length}/${titles.length} titles`);
    if (skipEpisodes) return;

    const refreshBefore = Date.now() - refreshHours * 3_600_000;
    const pendingRows = titleRows.filter((row) =>
      forceDetails ||
      row.catalogStatus !== "details_checked" ||
      !row.detailsCheckedAt ||
      new Date(row.detailsCheckedAt).getTime() < refreshBefore
    );
    console.log(`[catalog] ${provider}: details queued ${pendingRows.length}/${titleRows.length}${forceDetails ? " (forced)" : ""}`);
    let completed = 0;
    async function syncDetails(row) {
      const detailClient = await pool.connect();
      try {
        await detailClient.query("BEGIN");
        const { episodes, titlePatch } = unpackEpisodeResult(await adapter.episodes(row.item));
        await upsertEpisodesAndServers(detailClient, row.titleId, row.item, episodes);
        if (titlePatch) {
          await detailClient.query(
            `UPDATE source_catalog_titles
                SET genres=$1::jsonb, tags=$2::jsonb, provider_metadata=$3::jsonb
              WHERE id=$4`,
            [
              JSON.stringify(titlePatch.genres || []),
              JSON.stringify(titlePatch.tags || []),
              JSON.stringify(titlePatch.provider_metadata || {}),
              row.titleId,
            ],
          );
        }
        await detailClient.query(
          "UPDATE source_catalog_titles SET catalog_status=$1, details_checked_at=NOW(), last_error=NULL WHERE id=$2",
          [episodes.length ? "details_checked" : "partial", row.titleId],
        );
        await detailClient.query("COMMIT");
      } catch (error) {
        await detailClient.query("ROLLBACK").catch(() => {});
        await detailClient.query(
          "UPDATE source_catalog_titles SET catalog_status='partial', last_error=$1, last_seen_at=NOW() WHERE id=$2",
          [String(error?.message || error).slice(0, 500), row.titleId],
        ).catch(() => {});
      } finally {
        detailClient.release();
        completed++;
        if (completed % 50 === 0) console.log(`[catalog] ${provider}: details ${completed}/${titleRows.length}`);
      }
    }

    const queue = [...pendingRows];
    async function worker() {
      while (queue.length) {
        const row = queue.shift();
        if (row) await syncDetails(row);
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, pendingRows.length) }, worker));
    console.log(`[catalog] ${provider}: details complete (${completed}/${titleRows.length})`);
  } finally {
    client.release();
  }
}

async function main() {
  if (classifyMissing) {
    await runClassificationBackfill("stardima_catalog");
    await pool.end();
    return;
  }
  if (useSupabaseRest) {
    console.log("[catalog] using Supabase REST for the application database");
    for (const provider of providers) await runProviderViaSupabase(provider);
    await pool.end();
    return;
  }
  const migration = await readFile(migrationPath, "utf8");
  await pool.query(migration);
  console.log(`[catalog] schema ready; providers=${providers.join(",")} episodes=${!skipEpisodes}${titleLimit ? ` titleLimit=${titleLimit}` : ""}`);
  for (const provider of providers) await runProvider(provider);
  await pool.end();
}

main().catch(async (error) => {
  console.error("[catalog] fatal:", error?.stack || error);
  await pool.end().catch(() => {});
  process.exitCode = 1;
});