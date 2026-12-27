/** Grafana tools Claw adds to grafana-family connectors: listings only. The MCP service runs them (xyne-claw-mcp-common connector-tools/grafana.ts). */
import type { ConnectorToolInfo as McpToolInfo } from "./types.js";

export const GRAFANA_CUSTOM_TOOLS: McpToolInfo[] = [
  {
    name: "grafana-query-logs",
    description:
      "Query application logs from Victoria Logs via Grafana using LogsQL. " +
      "Key containers: xyne-backend, xyne-spaces-zero, xyne-logging-bridge (client-side). " +
      "Use field filters like container:\"name\" AND level:\"error\". " +
      "Client-side logs (logging-bridge) have fields: emailId, clientSessionId, platformName, event.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            'LogsQL query. Examples: container:"xyne-backend" AND level:"error", ' +
            'container:"xyne-spaces-zero" AND "Advancement exceeded timeout", ' +
            'container:"xyne-logging-bridge" AND emailId:"user@example.com"',
        },
        start: {
          type: "string",
          description: 'Start time — duration like "15m", "1h", "24h" or ISO timestamp',
        },
        end: { type: "string", description: "Optional end time (ISO timestamp). Omit for now." },
        limit: { type: "number", description: "Max log lines to return (default 50, max 200)" },
        datasourceUid: {
          type: "string",
          description:
            "Optional VictoriaLogs datasource UID for building an Explore citation link. " +
            "Defaults to the configured VictoriaLogs proxy datasource.",
        },
        datasourceType: {
          type: "string",
          description: 'Optional datasource type for the citation link (default "victoriametrics-logs-datasource").',
        },
      },
      required: ["query", "start"],
    },
  },
  {
    name: "grafana-list-metrics",
    description:
      "List available metric names from VictoriaMetrics. Call first to discover metrics before building PromQL. " +
      "Key metrics: zero_sync_hydration_total, zero_sync_active_clients, zero_sync_poke_time_seconds, zero_replication_events_total.",
    inputSchema: {
      type: "object",
      properties: {
        filter: { type: "string", description: 'Substring to filter metric names (e.g. "zero", "http", "sync")' },
      },
    },
  },
  {
    name: "grafana-query-metrics",
    description:
      "Execute PromQL query against VictoriaMetrics via Grafana. Supports range and instant queries. " +
      "For histograms: histogram_quantile(0.95, sum(rate(METRIC_bucket[5m])) by (le)). " +
      "For client-side metrics use increase(...[1h])/3600 not rate().",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "PromQL expression" },
        start: { type: "string", description: "Start time — ISO timestamp" },
        end: { type: "string", description: "End time — ISO timestamp. Defaults to now." },
        step: { type: "string", description: 'Resolution step for range queries (default "60s")' },
        queryType: { type: "string", description: '"range" (default) or "instant"' },
        datasourceUid: {
          type: "string",
          description:
            "Optional VictoriaMetrics datasource UID for building an Explore citation link. " +
            "Defaults to the configured VictoriaMetrics proxy datasource.",
        },
        datasourceType: {
          type: "string",
          description: 'Optional datasource type for the citation link (default "victoriametrics-datasource").',
        },
      },
      required: ["query", "start"],
    },
  },
  {
    name: "grafana-query-database",
    description:
      "Query with SQL any SQL datasource wired into this Grafana instance " +
      "(PostgreSQL / MySQL / MSSQL / ClickHouse / etc.) via /api/ds/query. " +
      "Workflow: first call `list_datasources` to discover the UID + type, then pass them here. " +
      "One SELECT (or WITH ... SELECT) statement only, and none that calls a function that changes something: " +
      "it runs with the rights of the datasource's own database user. For ClickHouse, use ISO timestamps " +
      "in the SQL itself (Grafana relative ranges aren't honored by all SQL plugins).",
    inputSchema: {
      type: "object",
      properties: {
        datasourceUid: {
          type: "string",
          description:
            "Datasource UID from list_datasources. Required — never guess; the previous hardcoded " +
            "Spaces-Postgres default has been removed.",
        },
        datasourceType: {
          type: "string",
          description:
            'Grafana datasource type, e.g. "grafana-postgresql-datasource", "mysql", ' +
            '"grafana-clickhouse-datasource". Get it from list_datasources.',
        },
        sql: { type: "string", description: 'SQL query (SELECT or WITH ... SELECT). e.g. "SELECT count(*) FROM channels"' },
        timeRange: { type: "string", description: 'Time range context (default "1h"). e.g. "1h", "6h", "24h"' },
      },
      required: ["datasourceUid", "datasourceType", "sql"],
    },
  },
];
