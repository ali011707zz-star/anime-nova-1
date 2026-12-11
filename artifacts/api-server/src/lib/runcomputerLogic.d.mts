export declare const RUNCOMPUTER_FREE_MODEL: string;
export declare const RUNCOMPUTER_MODEL_ID: string;
export declare const RUNCOMPUTER_API_URL: string;
export declare const RUNCOMPUTER_MAX_TOKENS: number;
export declare const RUNCOMPUTER_TIMEOUT_MS: number;
export declare function isRuncomputerModelId(model?: string | null): boolean;
export declare function buildRuncomputerRequest(opts?: {
  prompt?: string;
  contextSummary?: string | null;
}): {
  model: string;
  messages: Array<{ role: string; content: string }>;
  max_tokens: number;
  temperature: number;
};
export declare function parseRuncomputerReply(data: unknown): string;
export declare function runcomputerFailure(status: number, data: unknown): string;
