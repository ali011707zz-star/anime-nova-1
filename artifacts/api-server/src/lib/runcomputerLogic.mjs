// Runcomputer free-model lock: this is the ONLY model the bot may call there.
// The account has no balance/payment method, so never add a paid fallback here.
export const RUNCOMPUTER_FREE_MODEL = "deepseek-v4.1-flash-1017";
export const RUNCOMPUTER_MODEL_ID = `runcomputer:${RUNCOMPUTER_FREE_MODEL}`;
export const RUNCOMPUTER_API_URL = "https://api.runcomputer.id/v1/chat/completions";
// The model reasons before answering; a small cap can end before any content.
export const RUNCOMPUTER_MAX_TOKENS = 3000;
export const RUNCOMPUTER_TIMEOUT_MS = 75_000;

export function isRuncomputerModelId(model) {
  return String(model || "").trim() === RUNCOMPUTER_MODEL_ID;
}

export function buildRuncomputerRequest({ prompt, contextSummary } = {}) {
  const messages = [];
  const context = String(contextSummary || "").trim();
  if (context) messages.push({ role: "system", content: context.slice(0, 24000) });
  messages.push({ role: "user", content: String(prompt || "").slice(0, 24000) });
  return {
    model: RUNCOMPUTER_FREE_MODEL,
    messages,
    max_tokens: RUNCOMPUTER_MAX_TOKENS,
    temperature: 0.2,
  };
}

export function parseRuncomputerReply(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : String(part?.text || "")))
      .join("")
      .trim();
  }
  return "";
}

export function runcomputerFailure(status, data) {
  const detail = String(data?.error?.message || data?.error || data?.message || "").trim();
  return detail ? `runcomputer_http_${status}: ${detail.slice(0, 160)}` : `runcomputer_http_${status}`;
}
