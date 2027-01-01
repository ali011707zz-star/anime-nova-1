export function parsePostgrestFilter(col: string, val: string): { sql: string; value: any };
export function buildPgWhere(
  filters?: Record<string, string | number | undefined>,
  startIdx?: number,
): { where: string; values: any[]; nextIdx: number };
export function buildPgOrder(orderStr?: string | null): string;
export function isSupabaseQuotaRestricted(status: number, bodyText?: string): boolean;
