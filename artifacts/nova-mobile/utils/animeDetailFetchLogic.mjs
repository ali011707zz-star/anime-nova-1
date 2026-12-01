const INVALID_ID_TOKENS = new Set(["", "undefined", "null", "nan"]);

function firstParam(value) {
  if (Array.isArray(value)) return typeof value[0] === "string" ? value[0] : "";
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

/**
 * Normalizes route search params for `/anime/[id]` so missing/array/"undefined"
 * params can never leave the screen stuck in an infinite loading state.
 */
export function normalizeDetailParams(input = {}) {
  const rawIdTrimmed = firstParam(input.id).trim();
  const isInvalidToken = INVALID_ID_TOKENS.has(rawIdTrimmed.toLowerCase());
  const rawId = isInvalidToken ? "" : rawIdTrimmed;
  const isNumericId = /^\d+$/.test(rawId);
  const parsedNumeric = isNumericId ? parseInt(rawId, 10) : NaN;
  const numericId = Number.isSafeInteger(parsedNumeric) && parsedNumeric > 0 ? parsedNumeric : null;

  const rawSource = firstParam(input.src).trim().toLowerCase();
  const source = rawSource === "mal" || rawSource === "kitsu" || rawSource === "anslayer" ? rawSource : "";

  const title = firstParam(input.title).trim();
  const english = firstParam(input.english).trim();
  const sourceTitle = title || english || "";
  const sourceCover = firstParam(input.cover).trim();
  const sourceEpisode = parseInt(firstParam(input.ep).trim() || "0", 10) || 0;

  const validId = Boolean(rawId) && (numericId !== null || Boolean(sourceTitle) || source === "mal" || source === "kitsu");

  return {
    rawId,
    numericId,
    isNumericId,
    validId,
    source,
    sourceTitle,
    sourceCover,
    sourceEpisode,
  };
}

/**
 * Builds an ordered, resilient fetch plan for anime detail metadata:
 * 1) VPS proxy (fast cache hit),
 * 2) Direct AniList GraphQL from the user's device IP (bypasses VPS 429/blips),
 * 3) One VPS retry,
 * 4) Title search fallback if ID lookup returns null (recovers MAL/Kitsu/stale IDs).
 */
export function buildDetailFetchPlan(params) {
  if (!params || !params.validId) return [];
  const steps = [];

  if ((params.source === "mal" || params.source === "kitsu") && params.rawId) {
    steps.push({
      kind: "meta-by-id",
      id: params.rawId,
      source: params.source,
      timeoutMs: 7500,
    });
    if (params.sourceTitle) {
      steps.push({ kind: "proxy-search", search: params.sourceTitle, timeoutMs: 6500 });
      steps.push({ kind: "direct-search", search: params.sourceTitle, timeoutMs: 6500 });
    }
    return steps;
  }

  if ((params.source === "anslayer" || !params.isNumericId) && params.sourceTitle) {
    steps.push({ kind: "proxy-search", search: params.sourceTitle, timeoutMs: 7000 });
    steps.push({ kind: "direct-search", search: params.sourceTitle, timeoutMs: 6500 });
    return steps;
  }

  if (params.numericId !== null) {
    steps.push({ kind: "proxy-id", numericId: params.numericId, timeoutMs: 7000 });
    steps.push({ kind: "direct-id", numericId: params.numericId, timeoutMs: 6500 });
    steps.push({ kind: "proxy-id", numericId: params.numericId, timeoutMs: 6500 });
    if (params.sourceTitle) {
      steps.push({ kind: "proxy-search", search: params.sourceTitle, timeoutMs: 6000 });
      steps.push({ kind: "direct-search", search: params.sourceTitle, timeoutMs: 6000 });
    }
  }

  return steps;
}

/**
 * Builds a safe `/anime/[id]` route string carrying title, english, cover, and
 * optional idSource (`mal`/`kitsu`/`anslayer`) so fallback cards resolve cleanly.
 */
export function buildAnimeDetailRoute(anime) {
  const rawId = anime?.id == null ? "" : String(anime.id).trim();
  if (!rawId || INVALID_ID_TOKENS.has(rawId.toLowerCase())) return null;

  const romaji = String(anime?.title?.romaji || "").trim();
  const english = String(anime?.title?.english || "").trim();
  const cover = String(anime?.coverImage?.extraLarge || anime?.coverImage?.large || "").trim();
  const srcRaw = String(anime?.idSource || "").trim().toLowerCase();
  const src = srcRaw === "mal" || srcRaw === "kitsu" || srcRaw === "anslayer" ? srcRaw : "";

  const qs = [
    `title=${encodeURIComponent(romaji || english)}`,
    `english=${encodeURIComponent(english)}`,
  ];
  if (cover) qs.push(`cover=${encodeURIComponent(cover)}`);
  if (src) qs.push(`src=${encodeURIComponent(src)}`);

  return `/anime/${encodeURIComponent(rawId)}?${qs.join("&")}`;
}

/**
 * Runs an async step with BOTH an AbortController signal and a hard JS timer
 * race, guaranteeing React Native Android fetch/json calls never hang forever.
 */
export async function withHardTimeout(fn, timeoutMs, parentSignal) {
  if (parentSignal?.aborted) {
    const err = new Error("aborted");
    err.name = "AbortError";
    throw err;
  }

  const stepController = new AbortController();
  const onParentAbort = () => stepController.abort();
  if (parentSignal) {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  let timerId = null;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => {
        stepController.abort();
        const err = new Error(`timeout_${timeoutMs}`);
        err.name = "TimeoutError";
        reject(err);
      }, timeoutMs);
    });

    return await Promise.race([
      Promise.resolve().then(() => fn(stepController.signal)),
      timeoutPromise,
    ]);
  } finally {
    if (timerId !== null) clearTimeout(timerId);
    if (parentSignal) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }
}

export function isValidAnimeMedia(media) {
  if (!media || typeof media !== "object") return false;
  const hasId = typeof media.id === "number" && media.id > 0;
  const hasTitle = Boolean(
    media.title && (media.title.romaji || media.title.english || media.title.native),
  );
  return hasId || hasTitle;
}

/**
 * Executes each step in the fetch plan until a valid Media payload is returned.
 * Errors or null responses on any step automatically fall through to the next.
 */
export async function executeDetailFetchPlan(plan, runners, parentSignal) {
  if (!Array.isArray(plan) || plan.length === 0) return null;

  for (const step of plan) {
    if (parentSignal?.aborted) return null;
    try {
      const media = await withHardTimeout(
        (signal) => {
          switch (step.kind) {
            case "meta-by-id":
              return runners.fetchMetaById(step.id, step.source, signal);
            case "proxy-id":
              return runners.fetchProxyById(step.numericId, signal);
            case "direct-id":
              return runners.fetchDirectById(step.numericId, signal);
            case "proxy-search":
              return runners.fetchProxyBySearch(step.search, signal);
            case "direct-search":
              return runners.fetchDirectBySearch(step.search, signal);
            default:
              return null;
          }
        },
        step.timeoutMs,
        parentSignal,
      );
      if (isValidAnimeMedia(media)) return media;
    } catch {
      if (parentSignal?.aborted) return null;
      // Continue cleanly to the next fallback step.
    }
  }

  return null;
}
