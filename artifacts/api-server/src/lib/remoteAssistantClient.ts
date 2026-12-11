import { getEnvOrDb } from "./dbConfig.js";
import {
  RUNCOMPUTER_API_URL,
  RUNCOMPUTER_MODEL_ID,
  RUNCOMPUTER_TIMEOUT_MS,
  buildRuncomputerRequest,
  isRuncomputerModelId,
  parseRuncomputerReply,
  runcomputerFailure,
} from "./runcomputerLogic.mjs";

export interface RemoteFetchResult {
  ok: boolean;
  status?: number;
  finalUrl?: string;
  title?: string;
  html?: string;
  mediaUrls?: string[];
  iframes?: string[];
  episodeLinks?: Array<{ text: string; url: string }>;
  textSample?: string;
  cookies?: string;
  error?: string;
}

export interface RemoteAiAskResult {
  ok: boolean;
  model?: string;
  sessionId?: string | null;
  reply?: string;
  error?: string;
}

async function getWorkerConfig(): Promise<{ baseUrl: string; secret: string } | null> {
  const baseUrl = String(await getEnvOrDb("NOVA_ASSISTANT_WORKER_URL")).trim().replace(/\/+$/, "");
  const secret = String(await getEnvOrDb("NOVA_ASSISTANT_WORKER_KEY")).trim();
  if (!baseUrl || !secret) return null;
  return { baseUrl, secret };
}

function getRuncomputerApiKey(): string {
  // Environment only: never read this secret from the database or code.
  return String(process.env.RUNCOMPUTER_API_KEY || "").trim();
}

export function isRuncomputerConfigured(): boolean {
  return Boolean(getRuncomputerApiKey());
}

export async function isRemoteAssistantConfigured(): Promise<boolean> {
  return isRuncomputerConfigured() || Boolean(await getWorkerConfig());
}

export async function getRemoteAssistantHealth(): Promise<any | null> {
  const cfg = await getWorkerConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(`${cfg.baseUrl}/health`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchViaRemoteWorker(
  url: string,
  opts: { includeHtml?: boolean; waitMs?: number; timeoutMs?: number } = {},
): Promise<RemoteFetchResult | null> {
  const cfg = await getWorkerConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(`${cfg.baseUrl}/fetch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Worker-Key": cfg.secret,
      },
      body: JSON.stringify({
        url,
        includeHtml: opts.includeHtml !== false,
        waitMs: opts.waitMs ?? 1800,
        timeoutMs: opts.timeoutMs ?? 28000,
      }),
      signal: AbortSignal.timeout(48000),
    });
    const data = (await res.json().catch(() => null)) as RemoteFetchResult | null;
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error || `HTTP ${res.status}` };
    }
    return data;
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err || "worker_unreachable") };
  }
}

export interface RemoteAiModelItem {
  id: string;
  label: string;
  provider: string;
}

export async function fetchRemoteAiModels(
  refresh = false,
): Promise<{ ok: boolean; defaultModel: string; models: string[]; items: RemoteAiModelItem[]; error?: string }> {
  const freeItem: RemoteAiModelItem = {
    id: RUNCOMPUTER_MODEL_ID,
    label: "DeepSeek V4.1 Flash (مجاني)",
    provider: "runcomputer",
  };
  const cfg = await getWorkerConfig();
  if (!cfg) {
    return isRuncomputerConfigured()
      ? { ok: true, defaultModel: RUNCOMPUTER_MODEL_ID, models: [RUNCOMPUTER_MODEL_ID], items: [freeItem] }
      : { ok: false, defaultModel: "", models: [], items: [], error: "assistant_not_configured" };
  }
  try {
    const res = await fetch(`${cfg.baseUrl}/ai/models${refresh ? "?refresh=1" : ""}`, {
      headers: { "X-Worker-Key": cfg.secret },
      signal: AbortSignal.timeout(25000),
    });
    const data = (await res.json().catch(() => null)) as any;
    if (!res.ok || !data?.ok) {
      return isRuncomputerConfigured()
        ? { ok: true, defaultModel: RUNCOMPUTER_MODEL_ID, models: [RUNCOMPUTER_MODEL_ID], items: [freeItem] }
        : { ok: false, defaultModel: "", models: [], items: [], error: data?.error || `HTTP ${res.status}` };
    }
    const models = Array.isArray(data.models) ? data.models.map(String) : [];
    const items: RemoteAiModelItem[] = Array.isArray(data.items)
      ? data.items.map((x: any) => ({
          id: String(x?.id || ""),
          label: String(x?.label || x?.id || ""),
          provider: String(x?.provider || ""),
        })).filter((x: RemoteAiModelItem) => x.id)
      : models.map((id: string) => ({ id, label: id.replace(/^(?:gemini|groq):/, ""), provider: id.split(":")[0] || "" }));
    if (isRuncomputerConfigured() && !items.some((x) => x.id === RUNCOMPUTER_MODEL_ID)) {
      items.unshift(freeItem);
      models.unshift(RUNCOMPUTER_MODEL_ID);
    }
    return {
      ok: true,
      defaultModel: isRuncomputerConfigured()
        ? RUNCOMPUTER_MODEL_ID
        : String(data.defaultModel || "gemini:gemini-3.5-flash-lite"),
      models,
      items,
    };
  } catch (err: any) {
    return isRuncomputerConfigured()
      ? { ok: true, defaultModel: RUNCOMPUTER_MODEL_ID, models: [RUNCOMPUTER_MODEL_ID], items: [freeItem] }
      : { ok: false, defaultModel: "", models: [], items: [], error: String(err?.message || err) };
  }
}

async function askRemoteWorkerAi(params: {
  prompt: string;
  model?: string;
  sessionId?: string | null;
  contextSummary?: string | null;
}): Promise<RemoteAiAskResult> {
  const cfg = await getWorkerConfig();
  if (!cfg) return { ok: false, error: "assistant_not_configured" };
  try {
    const res = await fetch(`${cfg.baseUrl}/ai/ask`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Worker-Key": cfg.secret,
      },
      body: JSON.stringify({
        prompt: params.prompt,
        ...(params.model ? { model: params.model } : {}),
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        ...(params.contextSummary ? { contextSummary: params.contextSummary } : {}),
      }),
      signal: AbortSignal.timeout(115000),
    });
    const data = (await res.json().catch(() => null)) as RemoteAiAskResult | null;
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error || `HTTP ${res.status}` };
    }
    return data;
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err) };
  }
}


async function askRuncomputerFreeAi(params: {
  prompt: string;
  contextSummary?: string | null;
}): Promise<RemoteAiAskResult> {
  const apiKey = getRuncomputerApiKey();
  if (!apiKey) return { ok: false, error: "runcomputer_not_configured" };
  try {
    const res = await fetch(RUNCOMPUTER_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      // Locked in runcomputerLogic to deepseek-v4.1-flash-1017 only.
      body: JSON.stringify(buildRuncomputerRequest(params)),
      signal: AbortSignal.timeout(RUNCOMPUTER_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => null)) as any;
    if (!res.ok) return { ok: false, error: runcomputerFailure(res.status, data) };
    const reply = parseRuncomputerReply(data);
    if (!reply) return { ok: false, error: "runcomputer_empty_reply" };
    return { ok: true, model: RUNCOMPUTER_MODEL_ID, sessionId: null, reply };
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err || "runcomputer_unreachable") };
  }
}

/**
 * Bot AI routing: the free Runcomputer model is first for internal work
 * (OCR cleanup, multi-work requests, external-source understanding) and
 * when selected in /models. Any failure (including 429) or a missing key
 * falls back to the existing Gemini/Groq worker, so the bot never breaks.
 * An explicitly selected Gemini/Groq model is respected for chat.
 */
export async function askRemoteAi(params: {
  prompt: string;
  model?: string;
  sessionId?: string | null;
  contextSummary?: string | null;
}): Promise<RemoteAiAskResult> {
  const wantsRuncomputer = !params.model || isRuncomputerModelId(params.model);
  if (wantsRuncomputer) {
    const free = await askRuncomputerFreeAi(params);
    if (free.ok) return free;
    const fallback = await askRemoteWorkerAi({
      ...params,
      model: "gemini:gemini-3.5-flash-lite",
      sessionId: null,
    });
    return fallback.ok ? fallback : { ok: false, error: fallback.error || free.error };
  }
  return askRemoteWorkerAi(params);
}
