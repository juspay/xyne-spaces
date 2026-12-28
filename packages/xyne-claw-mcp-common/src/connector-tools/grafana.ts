import type { Citation } from "xyne-claw-shared";
import { safeFetch } from "xyne-claw-shared/mcp/safe-fetch";
import { errorStart } from "./error-start.js";

// Grafana tool handlers; the listings are GRAFANA_CUSTOM_TOOLS in xyne-claw-shared/mcp/connector-tools/grafana.

// ── Execution handlers ──────────────────────────────────────────────────────

async function grafanaFetch(baseUrl: string, token: string, path: string, options?: RequestInit): Promise<Response> {
  const url = `${baseUrl.replace(/\/$/, "")}${path}`;
  // baseUrl comes from a user-stored connection credential: public addresses only,
  // checked on the address actually dialled (safeFetch), before the bearer token goes out.
  return safeFetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options?.headers ?? {}),
    },
    signal: AbortSignal.timeout(60_000),
  });
}

/** A failed reply as an error: its status and the start of its body, without the token. */
async function grafanaError(res: Response, token: string): Promise<Error> {
  const body = await res.text().catch(() => "");
  return new Error(`Grafana returned ${res.status}: ${errorStart(body, [token])}`);
}

async function resolveDatasourceByProxyId(
  baseUrl: string,
  token: string,
  numericId: number,
): Promise<{ uid: string; type: string } | null> {
  try {
    const res = await grafanaFetch(baseUrl, token, `/api/datasources/${numericId}`);
    if (!res.ok) return null;
    const ds = (await res.json()) as { uid?: string; type?: string };
    if (!ds.uid || !ds.type) return null;
    return { uid: ds.uid, type: ds.type };
  } catch {
    return null;
  }
}

/** Build a Grafana Explore deep link. The query is carried as a URL-encoded
 *  JSON `panes` data parameter — it can never alter the host/path. Base URL
 *  is the connection's credential `url` (normalized in mcp.ts as
 *  `url ?? baseUrl ?? grafanaUrl`): the same Grafana the query ran against, so
 *  the Explore link always opens the right instance. Server-side, never the
 *  model. Query field is chosen by datasource type: `rawSql` for SQL datasources,
 *  `query` for Lucene/KQL datasources (elasticsearch, loki), `expr` otherwise
 *  (prometheus/victoriametrics). Pane shape matches Grafana's own "Share"
 *  output: pane-level `datasource` is the bare uid STRING, per-query
 *  `datasource` is the {type, uid} object. `orgId=1` is required when orgs are
 *  enabled. */
function buildGrafanaExploreUrl(baseUrl: string, opts: {
  datasourceUid: string;
  datasourceType: string;
  query: string;
  from?: string | undefined;
  to?: string | undefined;
}): string {
  const base = baseUrl.replace(/\/+$/, "");
  const type = opts.datasourceType.toLowerCase();
  const queryField = grafanaExploreQueryField(type);
  const panes = {
    xyne: {
      datasource: opts.datasourceUid,
      queries: [
        {
          refId: "A",
          datasource: { type: opts.datasourceType, uid: opts.datasourceUid },
          [queryField]: opts.query,
        },
      ],
      range: { from: opts.from ?? "now-1h", to: opts.to ?? "now" },
    },
  };
  return `${base}/explore?schemaVersion=1&panes=${encodeURIComponent(JSON.stringify(panes))}&orgId=1`;
}

/** Convert a LogsQL duration ("15m", "1h") or ISO timestamp to a Grafana
 *  now-relative/epoch `from` value. Pass-through for now-relative/epoch. */
function grafanaFromTime(start: string | undefined): string | undefined {
  if (!start) return undefined;
  if (/^now/.test(start) || /T\d{2}:\d{2}/.test(start) || /^\d{13}$/.test(start)) return start;
  const m = /^(\d+)([smhd])$/.exec(start);
  if (m) return `now-${m[1]}${m[2]}`;
  return start;
}

/** Pick the Explore pane query field for a datasource type: `rawSql` for SQL
 *  datasources, `query` for Lucene/KQL ones (elasticsearch, loki), `expr`
 *  otherwise (prometheus/victoriametrics). Exported so the upstream-citation
 *  builder (which has only the tool name, not a handler) reuses the same rule. */
export function grafanaExploreQueryField(datasourceType: string): "rawSql" | "query" | "expr" {
  const t = datasourceType.toLowerCase();
  if (/postgres|mysql|mssql|clickhouse|sql/.test(t)) return "rawSql";
  if (/elasticsearch|loki/.test(t)) return "query";
  return "expr";
}

// ── Upstream mcp-grafana tools (query_elasticsearch, …) ────────────────────
// These run through the generic stdio `callTool` path (mcp.ts:callTool), NOT
// the local `grafana-*` switch — so they get no Explore link by default. They
// return only their result text from mcp-grafana; we can't inject an inline
// `[clf-…#N]` token into the model's own answer, so we attach the Explore link
// as a single `external` citation (chunkIndex 1) that mcp.ts merges into the
// call result. Rendering is the same surface the local tools' citations use.
//
// The map is keyed by the UPSTREAM tool name (the part after `Server__` in the
// agent-facing name, e.g. `Grafana__query_elasticsearch` → `query_elasticsearch`).
// Each entry infers the datasource TYPE from the tool name (the upstream input
// carries `datasourceUid` but not `datasourceType`), and names the params field
// that holds the query text. Adding another upstream tool is one entry here.
const UPSTREAM_GRAFANA_QUERY_TOOLS: Record<string, {
  datasourceType: string;
  queryParam: string;
  label: "logs" | "metrics" | "sql";
}> = {
  // Elasticsearch input: { index, limit, query, datasourceUid } — no type, no
  // time range. Type inferred as "elasticsearch"; range defaults to now-1h.
  query_elasticsearch: { datasourceType: "elasticsearch", queryParam: "query", label: "logs" },
};

/** Build an Explore citation for an UPSTREAM mcp-grafana query tool (one not
 *  handled by the local grafana-* switch). Returns null when the tool isn't a
 *  known query tool, has no usable query text, or lacks a datasourceUid — in
 *  which case mcp.ts just forwards the result unchanged. `datasourceType` is
 *  taken from params when present, else inferred from the tool name. Mirrors
 *  the local handlers' citation shape exactly so the same frontend surface
 *  resolves it. */
export function buildUpstreamGrafanaCitation(
  baseUrl: string,
  tool: string,
  params: Record<string, unknown>,
): Citation | null {
  const spec = UPSTREAM_GRAFANA_QUERY_TOOLS[tool];
  if (!spec) return null;
  const query = typeof params[spec.queryParam] === "string" ? (params[spec.queryParam] as string) : "";
  if (!query.trim()) return null;
  const datasourceUid = (params["datasourceUid"] as string | undefined) ?? "";
  if (!datasourceUid) return null;
  const datasourceType = (params["datasourceType"] as string | undefined) ?? spec.datasourceType;
  const url = buildGrafanaExploreUrl(baseUrl, {
    datasourceUid,
    datasourceType,
    query,
    from: grafanaFromTime((params["start"] as string | undefined) ?? (params["from"] as string | undefined)),
    to: (params["end"] as string | undefined) ?? (params["to"] as string | undefined),
  });
  return { kind: "external", url, chunkIndex: 1, label: grafanaCitationLabel(spec.label, query) };
}

// ── Citation emission (mirrors xyne-spaces-tools.ts) ───────────────────────
// This branch's citation model is INLINE `[clf-<toolCallId>#N]` tokens: the
// tool emits `[clf-__TOOL_CALL_ID__#N]` inside its result text (one per
// result chunk) and a matching `Citation` with `chunkIndex: N` via `okCited`.
// claw's mcp.ts replaces the `__TOOL_CALL_ID__` placeholder with the real
// toolCallId before the agent sees the result; the agent copies the token
// verbatim into its answer, and the frontend resolves it against
// `ToolInvocation.citations` by exact `chunkIndex` match. We do NOT append a
// citations section at the end (the run prompt forbids it). One Explore link
// per query → one chunk → chunkIndex 1.

const TOOL_CALL_ID_PLACEHOLDER = "__TOOL_CALL_ID__";

/** `[clf-__TOOL_CALL_ID__#chunkIndex]` — replaced with the real toolCallId by
 *  claw's mcp.ts injectToolCallIdIntoClawCitations. Mirrors spaces-tools. */
export function inlineCitationToken(chunkIndex: number): string {
  return `[clf-${TOOL_CALL_ID_PLACEHOLDER}#${chunkIndex}]`;
}

/** Prepend the chunk's inline citation token to the result's first line.
 *  Mirrors spaces-tools' prefixChunk so the agent copies a clickable token. */
export function prefixChunk(chunkIndex: number, text: string): string {
  const lines = text.split("\n");
  return [`${inlineCitationToken(chunkIndex)} ${lines[0]}`, ...lines.slice(1)].join("\n");
}

/** Build a Desk-readable citation label for an Explore link. Centralizes the
 *  label construction so every handler produces the same shape. */
function grafanaCitationLabel(kind: "logs" | "metrics" | "sql", query: string): string {
  const trimmed = query.trim().replace(/\s+/g, " ").slice(0, 60);
  const prefix =
    kind === "logs" ? "Grafana logs" : kind === "metrics" ? "Grafana metrics" : "Grafana SQL";
  return trimmed ? `${prefix}: ${trimmed}` : prefix;
}

/** Push an `external`-kind citation for chunk `chunkIndex` into `out`. Matches
 *  spaces-tools' pushThreadCitation/pushCanvasCitation shape (one Citation per
 *  chunk, tagged with its chunkIndex) — the frontend resolves the matching
 *  `[clf-<toolCallId>#chunkIndex]` token to this citation. */
function pushExternalCitation(
  out: Citation[],
  url: string | undefined | null,
  chunkIndex: number,
  label?: string,
): void {
  if (!url) return;
  out.push({ kind: "external", url, chunkIndex, ...(label ? { label } : {}) });
}

/** Attach citations to a handler result only when non-empty. Local Grafana
 *  handlers return { content, citations? } (no MCP _meta transport — they're
 *  handled in mcp.ts, not via the runner); mcp.ts unwrap() forwards `citations`
 *  so claw stashes them on the ToolInvocation. Mirrors spaces-tools' okCited. */
function okCited(content: string, citations: Citation[]): { content: string; citations?: Citation[] } {
  return citations.length > 0 ? { content, citations } : { content };
}

export async function handleGrafanaQueryLogs(
  credentials: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<{ content: string; citations?: Citation[] }> {
  const baseUrl = credentials["url"] as string;
  const token = credentials["token"] as string;

  const query = params["query"] as string;
  const start = params["start"] as string;
  const end = params["end"] as string | undefined;
  const limit = Math.min((params["limit"] as number) || 50, 200);

  const searchParams = new URLSearchParams({ query, start, limit: String(limit) });
  if (end) searchParams.set("end", end);

  const res = await grafanaFetch(baseUrl, token, `/api/datasources/proxy/8/select/logsql/query?${searchParams.toString()}`);
  if (!res.ok) throw await grafanaError(res, token);

  const text = await res.text();
  const lines = text.trim().split("\n").filter(Boolean);
  if (lines.length === 0) return { content: "No logs found matching the query." };

  const entries: string[] = [];
  const errorPatterns: Record<string, number> = {};

  for (const line of lines) {
    try {
      const log = JSON.parse(line) as Record<string, unknown>;
      const ts = log["_time"] ?? log["timestamp"] ?? "";
      const level = log["level"] ?? log["_msg_level"] ?? "";
      const container = log["container"] ?? "";
      const msg = log["_msg"] ?? log["message"] ?? log["msg"] ?? "";
      const pod = log["pod"] ?? "";
      entries.push(`[${ts}] [${container}/${pod}] [${level}] ${String(msg).slice(0, 500)}`);

      if (String(level).toLowerCase() === "error") {
        const pattern = String(msg).slice(0, 100);
        errorPatterns[pattern] = (errorPatterns[pattern] || 0) + 1;
      }
    } catch {
      entries.push(line.slice(0, 500));
    }
  }

  let result = `**Found ${lines.length} log entries**\n\n`;
  if (Object.keys(errorPatterns).length > 0) {
    result += "**Error Patterns:**\n";
    for (const [pattern, count] of Object.entries(errorPatterns).sort((a, b) => b[1] - a[1]).slice(0, 10)) {
      result += `- (${count}x) ${pattern}\n`;
    }
    result += "\n";
  }
  result += "**Logs:**\n```\n" + entries.join("\n") + "\n```";

  const resolvedLogsDs = await resolveDatasourceByProxyId(baseUrl, token, 8);
  const datasourceUid =
    (params["datasourceUid"] as string | undefined) ?? resolvedLogsDs?.uid ?? "victoria-logs";
  const datasourceType =
    (params["datasourceType"] as string | undefined) ?? resolvedLogsDs?.type ?? "victoriametrics-logs-datasource";
  const url = buildGrafanaExploreUrl(baseUrl, {
    datasourceUid,
    datasourceType,
    query,
    from: grafanaFromTime(start),
    to: end,
  });
  const citations: Citation[] = [];
  pushExternalCitation(citations, url, 1, grafanaCitationLabel("logs", query));
  return okCited(prefixChunk(1, result), citations);
}

export async function handleGrafanaListMetrics(
  credentials: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<string> {
  const baseUrl = credentials["url"] as string;
  const token = credentials["token"] as string;
  const filter = params["filter"] as string | undefined;

  const res = await grafanaFetch(baseUrl, token, "/api/datasources/proxy/7/api/v1/label/__name__/values");
  if (!res.ok) throw await grafanaError(res, token);

  const data = (await res.json()) as { data?: string[] };
  let metrics = data.data ?? [];

  if (filter) {
    const lower = filter.toLowerCase();
    metrics = metrics.filter((m) => m.toLowerCase().includes(lower));
  }

  if (metrics.length === 0) return filter ? `No metrics found matching "${filter}".` : "No metrics found.";
  return `**${metrics.length} metrics found:**\n${metrics.join("\n")}`;
}

export async function handleGrafanaQueryMetrics(
  credentials: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<{ content: string; citations?: Citation[] }> {
  const baseUrl = credentials["url"] as string;
  const token = credentials["token"] as string;

  const query = params["query"] as string;
  const start = params["start"] as string;
  const end = (params["end"] as string) || new Date().toISOString();
  const step = (params["step"] as string) || "60s";
  const queryType = (params["queryType"] as string) || "range";

  const startTs = String(Math.floor(new Date(start).getTime() / 1000));
  const endTs = String(Math.floor(new Date(end).getTime() / 1000));

  let path: string;
  const sp = new URLSearchParams({ query });

  if (queryType === "instant") {
    sp.set("time", endTs);
    path = `/api/datasources/proxy/7/api/v1/query?${sp.toString()}`;
  } else {
    sp.set("start", startTs);
    sp.set("end", endTs);
    sp.set("step", step);
    path = `/api/datasources/proxy/7/api/v1/query_range?${sp.toString()}`;
  }

  const res = await grafanaFetch(baseUrl, token, path);
  if (!res.ok) throw await grafanaError(res, token);

  const data = (await res.json()) as {
    data?: {
      resultType?: string;
      result?: Array<{ metric: Record<string, string>; values?: [number, string][]; value?: [number, string] }>;
    };
  };

  const results = data.data?.result ?? [];
  if (results.length === 0) return { content: "No data returned for this query." };

  let output = `**Query:** \`${query}\`\n**Type:** ${data.data?.resultType ?? queryType}\n**Results:** ${results.length} series\n\n`;

  for (const series of results.slice(0, 20)) {
    const labels = Object.entries(series.metric).map(([k, v]) => `${k}="${v}"`).join(", ");

    if (series.value) {
      const [ts, val] = series.value;
      output += `- {${labels}} → **${val}** (at ${new Date(ts * 1000).toISOString()})\n`;
    } else if (series.values) {
      const vals = series.values.map(([, v]) => parseFloat(v));
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const last = vals[vals.length - 1];
      output += `- {${labels || "total"}} → last: **${last?.toFixed(4)}**, min: ${min.toFixed(4)}, max: ${max.toFixed(4)} (${series.values.length} points)\n`;
    }
  }

  const resolvedMetricsDs = await resolveDatasourceByProxyId(baseUrl, token, 7);
  const datasourceUid =
    (params["datasourceUid"] as string | undefined) ?? resolvedMetricsDs?.uid ?? "victoria-metrics";
  const datasourceType =
    (params["datasourceType"] as string | undefined) ?? resolvedMetricsDs?.type ?? "victoriametrics-datasource";
  const url = buildGrafanaExploreUrl(baseUrl, {
    datasourceUid,
    datasourceType,
    query,
    from: start,
    to: end,
  });
  const citations: Citation[] = [];
  pushExternalCitation(citations, url, 1, grafanaCitationLabel("metrics", query));
  return okCited(prefixChunk(1, output), citations);
}

// Statements that write, also inside a WITH or after a SELECT with no ";" between them (T-SQL). In a
// name they are no statement: phase2update.
const WRITE_WORD = /(?<![a-z_]\d{0,30})(?:INSERT|UPDATE|DELETE|MERGE|INTO|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|ATTACH|DETACH|OPTIMIZE|EXEC|EXECUTE|DBCC|SHUTDOWN)\b/i;

/** What a write statement or function looks like, for a text: a function can run it, or the text may be none to this database. */
const WRITE_PHRASE = new RegExp(
  "(?<![a-z_]\\d{0,30})(?:" +
    [
      "DELETE\\s+(?:[^\\s;']+\\s+){0,3}(?:FROM|WHERE)\\b",
      "(?:INSERT|REPLACE)\\s+(?:[a-z_]+\\s+){0,3}INTO\\b",
      "INSERT\\s+[^\\s;'(]+\\s*(?:\\([^)]{0,1000}\\)\\s*)?(?:VALUES|SELECT|DEFAULT|SET)\\b",
      "UPDATE\\s[^;]{1,1000}?\\bSET\\s[^;]{1,200}?=",
      "MERGE\\s+(?:INTO\\b|(?:[^\\s;']+\\s+){1,4}USING\\b)",
      "INTO\\s+(?:OUTFILE\\b|DUMPFILE\\b|[^\\s;']+\\s+FROM\\b)",
      "(?:DROP|ALTER|CREATE|TRUNCATE|ATTACH|DETACH|OPTIMIZE)\\s+(?:[a-z]+\\s+){0,3}(?:TABLE|VIEW|INDEX|DATABASE|SCHEMA|USER|ROLE|LOGIN|FUNCTION|PROCEDURE|PROC|SEQUENCE|TRIGGER|EVENT|EXTENSION|TYPE|DOMAIN|DICTIONARY|POLICY|SERVER|SYSTEM|TABLESPACE|PUBLICATION|SUBSCRIPTION|MODEL)\\s+[^\\s']",
      "(?:GRANT|REVOKE)\\s[\\w\\s,()*]{1,300}?\\s(?:ON|TO|FROM)\\s",
      "COPY\\s+[^;']{1,1000}?\\s(?:TO|FROM)\\s+(?:PROGRAM\\b|STDIN\\b|STDOUT\\b|')",
      "CALL\\s+[\\w.\"`]+\\(",
      "EXEC(?:UTE)?\\s*(?:\\(|\\s(?:IMMEDIATE|[sx]p_\\w+)\\b)",
      "(?:DELETE|TRUNCATE|EXEC|EXECUTE)\\s+[\\w.\"`[\\]]+\\s*$",
      // A comment where the next word would be.
      "(?:INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|ATTACH|DETACH|OPTIMIZE)\\s*(?:/\\*|--|#[^\\n]{0,200}\\n)",
      // Functions that write, run other SQL or act on the server.
      "(?:nextval|setval|set_config|lo_(?:import|export|unlink|put|creat|create|from_bytea)|lowrite|dblink\\w{0,60}|query_to_xml\\w{0,60}|openrowset|openquery|opendatasource" +
        "|pg_(?:terminate|cancel|reload|rotate|switch|create|drop|promote|logical|notify)\\w{0,60})[\"`\\]]?\\s*\\(",
    ].join("|") +
    // A text that is a TRUNCATE, and MySQL's comment that runs.
    ")|['\"$]\\s*TRUNCATE\\s+[\\w.]+\\s*['\"$;]|/\\*M?!",
  "i",
);

const QUOTED = /'[^']*'|"[^"]*"/g;
/**
 * What the databases read differently around a quote: a backslash, a comment, a $tag$, a [name] or
 * `name`, three quotes in a row, a curly quote, a prefix such as E'' or q''.
 */
const QUOTES_DIFFER = /\\|--|\/\*|\/\/|#|\$[^\0-\x20$]*\$|\[|`|'''|"""|[\u2018\u2019\u201c\u201d]|(?<![a-z0-9_])n?[eq]'/i;

const COMMENT = /\/\*[^]*?(?:\*\/|$)|(?:--|#)[^\r\n]*/g;

/** A statement without what is in quotes, or null when where a quote ends depends on the database. */
function withoutQuoted(sql: string): string | null {
  if (!/['"]/.test(sql)) return sql;
  const rest = sql.replace(QUOTED, " ? ");
  return QUOTES_DIFFER.test(sql) || /['"]/.test(rest) ? null : rest;
}

/** Why a statement isn't sent, or null: one SELECT or WITH is. What it may do is up to the datasource's own database user. */
export function sqlRefusal(sql: string): string | null {
  if (!/^(?:-- [ -~]*\r?\n\s*)*(?:SELECT|WITH)\b/i.test(sql)) return "Only SELECT (or WITH ... SELECT) queries are allowed.";
  // A last ";" may have a comment of one line behind it.
  const statement = sql.replace(/;\s{0,20}--[^\r\n;]{0,200}$/, ";");
  const plain = withoutQuoted(statement);
  const found = (plain === null ? null : WRITE_WORD.exec(plain)) ?? WRITE_PHRASE.exec(sql) ?? WRITE_PHRASE.exec(sql.replace(COMMENT, " "));
  if (found) return `"${found[0].trim().slice(0, 60)}" is not allowed, inside quotes either: only statements that read are sent.`;
  // Nothing but blanks after a ";". Where quotes aren't clear, one right before a quote is text (`';'`, `'; '`).
  const next = (plain === null ? /;(?!\s?')([^]*)$/ : /;([^]*)$/).exec(plain ?? statement)?.[1] ?? "";
  if (!/[^;\s]/.test(next)) return null;
  return `Send one statement: nothing may follow a semicolon.${plain === null ? " In a statement with a comment, a backslash, a bracket or a special quote, one inside quotes counts too." : ""}`;
}

export async function handleGrafanaQueryDatabase(
  credentials: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<{ content: string; citations?: Citation[] }> {
  const baseUrl = credentials["url"] as string;
  const token = credentials["token"] as string;

  const datasourceUid = params["datasourceUid"] as string | undefined;
  const datasourceType = params["datasourceType"] as string | undefined;
  const sql = (params["sql"] as string).trim();
  const timeRange = (params["timeRange"] as string) || "1h";

  if (!datasourceUid || !datasourceType) {
    return { content: "Error: datasourceUid and datasourceType are required. Call list_datasources first to discover them." };
  }
  const refusal = sqlRefusal(sql);
  if (refusal) return { content: `Error: ${refusal}` };

  const res = await grafanaFetch(baseUrl, token, "/api/ds/query", {
    method: "POST",
    body: JSON.stringify({
      queries: [{
        refId: "A",
        datasource: { uid: datasourceUid, type: datasourceType },
        rawSql: sql,
        format: "table",
      }],
      from: `now-${timeRange}`,
      to: "now",
    }),
  });

  if (!res.ok) throw await grafanaError(res, token);

  const data = (await res.json()) as {
    results?: Record<string, { frames?: Array<{ schema?: { fields?: Array<{ name: string }> }; data?: { values?: unknown[][] } }> }>;
  };

  const frame = data.results?.["A"]?.frames?.[0];
  if (!frame) return { content: "No results returned." };

  const columns = frame.schema?.fields?.map((f) => f.name) ?? [];
  const values = frame.data?.values ?? [];
  if (columns.length === 0) return { content: "Empty result set." };

  const rowCount = values[0]?.length ?? 0;
  let output = `**Query:** \`${sql}\`\n**Rows:** ${rowCount}\n\n`;
  output += `| ${columns.join(" | ")} |\n`;
  output += `| ${columns.map(() => "---").join(" | ")} |\n`;

  for (let r = 0; r < Math.min(rowCount, 50); r++) {
    const row = columns.map((_, c) => String(values[c]?.[r] ?? ""));
    output += `| ${row.join(" | ")} |\n`;
  }
  if (rowCount > 50) output += `\n... and ${rowCount - 50} more rows`;

  // SQL Explore deep-links are plugin-dependent; rawSql is used for SQL
  // datasources. Where the plugin ignores it the link still opens Explore on
  // the right datasource. The SQL is data only (can't alter host/path).
  const url = buildGrafanaExploreUrl(baseUrl, {
    datasourceUid,
    datasourceType,
    query: sql,
    from: `now-${timeRange}`,
    to: "now",
  });
  const citations: Citation[] = [];
  pushExternalCitation(citations, url, 1, grafanaCitationLabel("sql", sql));
  return okCited(prefixChunk(1, output), citations);
}
