const SAFE_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function quoteIdent(col) {
  const raw = String(col || "");
  if (SAFE_IDENT.test(raw)) {
    return `"${raw}"`;
  }
  // Support PostgREST JSON/JSONB path selectors like:
  // provider_metadata->classification->>status
  if (raw.includes("->")) {
    const tokens = raw.split(/(->?>)/);
    if (tokens.length >= 3 && tokens.length % 2 === 1) {
      const base = tokens[0];
      if (!SAFE_IDENT.test(base)) {
        throw new Error(`Invalid SQL identifier: ${col}`);
      }
      let expr = `"${base}"`;
      for (let i = 1; i < tokens.length; i += 2) {
        const op = tokens[i];
        const key = tokens[i + 1];
        if ((op !== "->" && op !== "->>") || !SAFE_IDENT.test(key)) {
          throw new Error(`Invalid SQL identifier: ${col}`);
        }
        expr += `${op}'${key}'`;
      }
      return expr;
    }
  }
  throw new Error(`Invalid SQL identifier: ${col}`);
}

function normalizeLikePattern(raw) {
  // PostgREST uses '*' as wildcard in ilike/like filters; PostgreSQL uses '%'.
  if (raw.includes("*") && !raw.includes("%")) {
    return raw.replace(/\*/g, "%");
  }
  return raw;
}

export function parsePostgrestFilter(col, val) {
  const qCol = quoteIdent(col);
  const str = String(val ?? "");
  const dotIdx = str.indexOf(".");
  if (dotIdx === -1) return { sql: `${qCol} = $?`, value: str };

  const op = str.slice(0, dotIdx);
  const raw = str.slice(dotIdx + 1);

  if (op === "not") {
    if (raw === "is.null") return { sql: `${qCol} IS NOT NULL`, value: undefined };
    const inner = parsePostgrestFilter(col, raw);
    return { sql: `NOT (${inner.sql})`, value: inner.value };
  }

  if (op === "is") {
    if (raw === "null") return { sql: `${qCol} IS NULL`, value: undefined };
    if (raw === "not.null") return { sql: `${qCol} IS NOT NULL`, value: undefined };
    if (raw === "true") return { sql: `${qCol} IS TRUE`, value: undefined };
    if (raw === "false") return { sql: `${qCol} IS FALSE`, value: undefined };
  }

  if (op === "cs") {
    try {
      return { sql: `${qCol} @> $?::jsonb`, value: JSON.stringify(JSON.parse(raw)) };
    } catch {
      return { sql: "FALSE", value: undefined };
    }
  }

  if (op === "in") {
    const inner = raw.replace(/^\(|\)$/g, "");
    const values = inner.split(",").map((v) => v.trim()).filter(Boolean);
    if (values.length === 0) return { sql: "FALSE", value: undefined };
    const placeholders = values.map((_, i) => `$IDX_${i}`).join(", ");
    return { sql: `${qCol} IN (${placeholders})`, value: values };
  }

  const opMap = {
    eq: "=",
    neq: "!=",
    lt: "<",
    lte: "<=",
    gt: ">",
    gte: ">=",
    like: "LIKE",
    ilike: "ILIKE",
  };
  const sqlOp = opMap[op] || "=";
  const finalVal = op === "like" || op === "ilike" ? normalizeLikePattern(raw) : raw;
  return { sql: `${qCol} ${sqlOp} $?`, value: finalVal };
}

function splitTopLevelCommas(str) {
  const parts = [];
  let cur = "";
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    if (ch === "," && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export function buildPgWhere(filters = {}, startIdx = 1) {
  const SKIP = new Set(["select", "limit", "offset", "order"]);
  const conds = [];
  const values = [];
  let idx = startIdx;

  const pushParsed = (parsed) => {
    if (parsed.value !== undefined) {
      if (Array.isArray(parsed.value)) {
        let resolved = parsed.sql;
        for (let i = 0; i < parsed.value.length; i++) {
          resolved = resolved.replace(`$IDX_${i}`, `$${idx}`);
          values.push(parsed.value[i]);
          idx++;
        }
        return resolved;
      }
      const resolved = parsed.sql.replace("$?", `$${idx}`);
      values.push(parsed.value);
      idx++;
      return resolved;
    }
    return parsed.sql;
  };

  for (const [k, v] of Object.entries(filters)) {
    if (SKIP.has(k) || v === undefined || v === null) continue;
    const strVal = String(v).trim();
    if (k === "or") {
      const inner = strVal.replace(/^\(|\)$/g, "");
      const branches = splitTopLevelCommas(inner);
      const orParts = [];
      for (const branch of branches) {
        const dotIdx = branch.indexOf(".");
        if (dotIdx <= 0) continue;
        const col = branch.slice(0, dotIdx).trim();
        const expr = branch.slice(dotIdx + 1).trim();
        if (!SAFE_IDENT.test(col) && !col.includes("->")) continue;
        orParts.push(pushParsed(parsePostgrestFilter(col, expr)));
      }
      if (orParts.length > 0) {
        conds.push(`(${orParts.join(" OR ")})`);
      }
      continue;
    }
    conds.push(pushParsed(parsePostgrestFilter(k, strVal)));
  }

  return {
    where: conds.length ? "WHERE " + conds.join(" AND ") : "",
    values,
    nextIdx: idx,
  };
}

export function buildPgOrder(orderStr) {
  if (!orderStr) return "";
  const parts = String(orderStr)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const clauses = [];
  for (const part of parts) {
    const tokens = part.split(".");
    const col = tokens[0]?.trim();
    if (!col || !SAFE_IDENT.test(col)) continue;
    const dir = tokens[1]?.toUpperCase() === "DESC" ? "DESC" : "ASC";
    const nullsToken = tokens[2]?.toLowerCase();
    const nullsClause =
      nullsToken === "nullslast" ? " NULLS LAST" :
      nullsToken === "nullsfirst" ? " NULLS FIRST" : "";
    clauses.push(`${quoteIdent(col)} ${dir}${nullsClause}`);
  }
  return clauses.length ? `ORDER BY ${clauses.join(", ")}` : "";
}

export function isSupabaseQuotaRestricted(status, bodyText = "") {
  if (status === 402) return true;
  const lower = String(bodyText || "").toLowerCase();
  return lower.includes("exceed_egress_quota") || lower.includes("project is restricted");
}
