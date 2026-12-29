export declare function normalizeLegacyHost(url: string): string;
export declare function isFirstPartyMediaUrl(url: string, baseUrl?: string): boolean;
export declare function withMediaToken(url: string, token: string | null | undefined, baseUrl?: string): string;
export declare function shouldRetryWithFreshToken(url: string, baseUrl: string | undefined, alreadyRetried: boolean): boolean;
