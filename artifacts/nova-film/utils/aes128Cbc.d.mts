export function base64ToBytes(b64: string): Uint8Array;
export function utf8BytesToString(bytes: Uint8Array): string;
export function decryptAes128CbcPkcs7(
  cipherBytes: Uint8Array,
  keyBytes: Uint8Array,
  ivBytes: Uint8Array,
): Uint8Array;
export function deriveCastleKey16(securityKeyB64: string): Uint8Array;
export function decryptCastlePayload(encryptedB64: string, securityKeyB64: string): string;
