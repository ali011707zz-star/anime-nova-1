export type EpisodeAlertKind = "animation" | "film" | "drama" | "stardima";

export declare const ALLOWED_ALERT_KINDS: Set<string>;
export declare function normalizeAlertKind(kind: unknown): EpisodeAlertKind;
export declare function normalizeAlertContentKey(contentKind: unknown, contentKey: unknown): string;
export declare function makeAlertKey(contentKind: unknown, contentKey: unknown): string;
