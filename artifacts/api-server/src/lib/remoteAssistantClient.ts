import { getEnvOrDb } from "./dbConfig.js";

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

export async function isRemoteAssistantConfigured(): Promise<boolean> {
  return Boolean(await getWorkerConfig());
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
  const cfg = await getWorkerConfig();
  if (!cfg) return { ok: false, defaultModel: "", models: [], items: [], error: "assistant_not_configured" };
  try {
    const res = await fetch(`${cfg.baseUrl}/ai/models${refresh ? "?refresh=1" : ""}`, {
      headers: { "X-Worker-Key": cfg.secret },
      signal: AbortSignal.timeout(25000),
    });
    const data = (await res.json().catch(() => null)) as any;
    if (!res.ok || !data?.ok) {
      return { ok: false, defaultModel: "", models: [], items: [], error: data?.error || `HTTP ${res.status}` };
    }
    const models = Array.isArray(data.models) ? data.models.map(String) : [];
    const items: RemoteAiModelItem[] = Array.isArray(data.items)
      ? data.items.map((x: any) => ({
          id: String(x?.id || ""),
          label: String(x?.label || x?.id || ""),
          provider: String(x?.provider || ""),
        })).filter((x: RemoteAiModelItem) => x.id)
      : models.map((id: string) => ({ id, label: id.replace(/^(?:gemini|groq):/, ""), provider: id.split(":")[0] || "" }));
    return {
      ok: true,
      defaultModel: String(data.defaultModel || "gemini:gemini-3.5-flash-lite"),
      models,
      items,
    };
  } catch (err: any) {
    return { ok: false, defaultModel: "", models: [], items: [], error: String(err?.message || err) };
  }
}

export async function askRemoteAi(params: {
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
