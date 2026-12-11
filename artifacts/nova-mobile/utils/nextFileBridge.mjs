import { File } from "expo-file-system/next";

export function openSequentialPartWriter(partUri, appendBytes = 0) {
  if (!File) return null;
  const outFile = new File(partUri);
  if (appendBytes > 0 && outFile.exists) {
    const handle = outFile.open();
    handle.offset = appendBytes;
    return {
      writeBytes: (bytes) => handle.writeBytes(bytes),
      close: () => handle.close(),
    };
  }
  if (outFile.exists) outFile.delete();
  outFile.create();
  const handle = outFile.open();
  return {
    writeBytes: (bytes) => handle.writeBytes(bytes),
    close: () => handle.close(),
  };
}

export function readFileHeadBytes(fileUri, maxBytes = 512) {
  if (!File || !fileUri) return null;
  let handle = null;
  try {
    const file = new File(fileUri);
    if (!file.exists) return null;
    handle = file.open();
    if (typeof handle.readBytes === "function") {
      return handle.readBytes(maxBytes);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (handle) {
      try { handle.close(); } catch {}
    }
  }
}

/**
 * Random-access writer for parallel Range chunks: each worker owns a handle
 * and seeks to its chunk offset before writing, so 4-6 workers can fill one
 * .mpart file concurrently without corrupting each other.
 */
export function openRandomAccessWriter(partUri) {
  if (!File) return null;
  const outFile = new File(partUri);
  if (!outFile.exists) outFile.create();
  const handle = outFile.open();
  return {
    writeBytesAt: (offset, bytes) => {
      handle.offset = offset;
      handle.writeBytes(bytes);
    },
    close: () => handle.close(),
  };
}

export function ensureSizedFile(partUri, sizeBytes) {
  if (!File) return false;
  try {
    const outFile = new File(partUri);
    if (!outFile.exists) outFile.create();
    if (sizeBytes > 0 && outFile.size < sizeBytes) {
      const handle = outFile.open();
      try {
        handle.offset = sizeBytes - 1;
        handle.writeBytes(new Uint8Array([0]));
      } finally {
        handle.close();
      }
    }
    return true;
  } catch {
    return false;
  }
}
