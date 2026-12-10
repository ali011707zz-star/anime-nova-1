export function decodeBase64UrlBytes(input: string): Uint8Array;
export function decryptAes256Gcm(
  keyBytes: Uint8Array,
  ivBytes: Uint8Array,
  ciphertextWithTag: Uint8Array,
): Uint8Array | null;
export function decryptBysePlaybackPayload(playback: {
  algorithm?: string;
  iv?: string;
  payload?: string;
  key_parts?: string[];
} | null | undefined): { url: string; type: "hls" | "mp4" } | null;
