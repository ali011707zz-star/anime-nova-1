/**
 * Bounded response-body reading for Nova Film phone-side extraction.
 *
 * Crash context (Pad6, VX / Home Alone): server scan ran many extractions
 * and health probes in parallel while embed HTML / m3u8 / JSON bodies were
 * read with unbounded res.text()/res.arrayBuffer(). A single huge or
 * never-ending body (Range-ignoring CDN, HTML error page served as media,
 * gzip bomb-ish embed) could pin tens of MB per request, multiplied by
 * concurrency, until Android killed the process.
 *
 * Every phone-side body read now goes through here:
 *  - hard byte cap per content kind (HTML / m3u8 / JSON / SSE / subtitle)
 *  - body-read deadline (headers arriving is not enough)
 *  - reader.cancel() the moment the cap/deadline is hit, so the socket
 *    stops delivering instead of buffering the rest natively
 *  - Content-Length pre-check before reading a single chunk
 *
 * Primary path is the streaming reader (expo/fetch). The text() fallback
 * only runs on runtimes without a reader; it is still Content-Length
 * guarded and size-checked, and callers that can use expo/fetch do.
 */

export const BODY_CAPS = {
  html: 2 * 1024 * 1024,
  m3u8: 512 * 1024,
  json: 2 * 1024 * 1024,
  sse: 4 * 1024 * 1024,
  subtitle: 2 * 1024 * 1024,
  probe: 128 * 1024,
};

export class BoundedBodyError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "BoundedBodyError";
    this.code = code;
  }
}

function contentLengthOf(res) {
  try {
    const raw = res?.headers?.get?.("content-length");
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 && raw != null && raw !== "" ? n : null;
  } catch {
    return null;
  }
}

async function cancelBody(res) {
  try { await res?.body?.cancel?.(); } catch {}
}

/**
 * Read at most maxBytes from res.
 * truncate=false (HTML/JSON/m3u8): exceeding the cap throws BoundedBodyError
 *   ("too_large") — a truncated embed page/playlist is not trustworthy.
 * truncate=true (health probe): returns the first maxBytes and cancels.
 */
export async function readBoundedBytes(res, opts = {}) {
  const maxBytes = Math.max(1, Math.floor(Number(opts.maxBytes) || BODY_CAPS.html));
  const timeoutMs = Math.max(250, Math.floor(Number(opts.timeoutMs) || 8000));
  const truncate = Boolean(opts.truncate);
  const deadline = Date.now() + timeoutMs;

  const declared = contentLengthOf(res);
  if (declared != null && declared > maxBytes && !truncate) {
    await cancelBody(res);
    throw new BoundedBodyError("too_large", `content-length ${declared} > cap ${maxBytes}`);
  }

  const body = res?.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          try { await reader.cancel(); } catch {}
          throw new BoundedBodyError("body_timeout", `body read exceeded ${timeoutMs}ms`);
        }
        let timer = null;
        const read = reader.read();
        // Prevent an unhandled rejection if the deadline wins the race and
        // the pending read later rejects because of cancel().
        read.catch(() => {});
        const raced = await Promise.race([
          read,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new BoundedBodyError("body_timeout", `body read exceeded ${timeoutMs}ms`)),
              remaining,
            );
          }),
        ]).finally(() => { if (timer) clearTimeout(timer); });
        if (raced.done) break;
        const value = raced.value;
        if (!value || value.length === 0) continue;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += chunk.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          if (!truncate) {
            throw new BoundedBodyError("too_large", `body exceeded cap ${maxBytes}`);
          }
          chunks.push(chunk);
          break;
        }
        chunks.push(chunk);
      }
    } catch (err) {
      if (err instanceof BoundedBodyError) throw err;
      try { await reader.cancel(); } catch {}
      throw err;
    } finally {
      try { reader.releaseLock?.(); } catch {}
    }
    const out = new Uint8Array(Math.min(total, maxBytes));
    let off = 0;
    for (const c of chunks) {
      const take = Math.min(c.length, out.length - off);
      if (take <= 0) break;
      out.set(c.subarray(0, take), off);
      off += take;
    }
    return out;
  }

  // No streaming reader on this runtime. Content-Length was already
  // checked above; read text with a deadline race and size-check the
  // result. Callers on Android use expo/fetch, so this is a last resort.
  if (typeof res?.text !== "function") {
    throw new BoundedBodyError("no_reader", "response has no readable body");
  }
  let timer = null;
  const text = await Promise.race([
    res.text(),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new BoundedBodyError("body_timeout", `body read exceeded ${timeoutMs}ms`)),
        Math.max(1, deadline - Date.now()),
      );
    }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
  const bytes = new TextEncoder().encode(String(text || ""));
  if (bytes.length > maxBytes) {
    if (!truncate) {
      throw new BoundedBodyError("too_large", `body exceeded cap ${maxBytes}`);
    }
    return bytes.subarray(0, maxBytes);
  }
  return bytes;
}

export async function readBoundedText(res, opts = {}) {
  const bytes = await readBoundedBytes(res, opts);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/** Bounded JSON: cap + deadline first, parse second. Throws on bad JSON. */
export async function readBoundedJson(res, opts = {}) {
  const text = await readBoundedText(res, {
    maxBytes: BODY_CAPS.json,
    timeoutMs: 8000,
    ...opts,
  });
  return JSON.parse(text);
}

/**
 * Small FIFO concurrency limiter. Used to give the whole phone-side scan
 * a budget instead of every provider racing at full width: jobs start in
 * submission order, at most `max` run at once, nothing is dropped.
 */
export function createConcurrencyLimiter(max) {
  const limit = Math.max(1, Math.floor(Number(max) || 1));
  let running = 0;
  const queue = [];
  const pump = () => {
    while (running < limit && queue.length > 0) {
      const job = queue.shift();
      running += 1;
      job.fn().then(job.resolve, job.reject).finally(() => {
        running -= 1;
        pump();
      });
    }
  };
  return {
    run(fn) {
      return new Promise((resolve, reject) => {
        queue.push({ fn, resolve, reject });
        pump();
      });
    },
    get running() { return running; },
    get queued() { return queue.length; },
  };
}

/** Run items through a worker pool, starting in original order. */
export async function mapWithConcurrency(items, max, worker) {
  const list = Array.from(items || []);
  const results = new Array(list.length);
  let next = 0;
  const runners = [];
  const width = Math.max(1, Math.min(Math.floor(Number(max) || 1), list.length || 1));
  for (let w = 0; w < width; w += 1) {
    runners.push((async () => {
      for (;;) {
        const idx = next;
        next += 1;
        if (idx >= list.length) return;
        results[idx] = await worker(list[idx], idx);
      }
    })());
  }
  await Promise.all(runners);
  return results;
}
