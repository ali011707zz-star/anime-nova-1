export interface SequentialPartWriter {
  writeBytes(bytes: Uint8Array): void;
  close(): void;
}

export interface RandomAccessWriter {
  writeBytesAt(offset: number, bytes: Uint8Array): void;
  close(): void;
}

export declare function openSequentialPartWriter(partUri: string, appendBytes?: number): SequentialPartWriter | null;
export declare function openRandomAccessWriter(partUri: string): RandomAccessWriter | null;
export declare function ensureSizedFile(partUri: string, sizeBytes: number): boolean;
export declare function readFileHeadBytes(fileUri: string, maxBytes?: number): Uint8Array | null;
