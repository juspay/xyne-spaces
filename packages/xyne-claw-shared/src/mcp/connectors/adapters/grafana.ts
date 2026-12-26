import type { StdioMcpAdapter } from "../types.js";

// Explicit tool set for `mcp-grafana`. Without `--enabled-tools` the server
// falls back to its built-in default set — yesterday's release dropped this
// flag, which silently changed which Grafana tools were available. Pin the full
// intended list so the surface is deterministic across mcp-grafana versions.
const GRAFANA_ENABLED_TOOLS = [
  "search", "datasource", "incident", "prometheus", "loki", "alerting",
  "dashboard", "folder", "oncall", "asserts", "sift", "pyroscope",
  "navigation", "proxied", "annotations", "rendering", "runpanelquery",
  "examples", "cloudwatch", "elasticsearch", "clickhouse",
].join(",");

/** Keep in step with xyne-claw-mcp-service mcp-packages/python/in/mcp-grafana.in. */
export const GRAFANA_MCP_VERSION = "1.6.3";

export const grafanaAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "grafana",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "analyze_loki_labels",
    "check_datasources_health",
    "describe_sql_table",
    "diff_tempo_traces",
    "get_alert_group",
    "get_annotation_tags",
    "get_annotations",
    "get_assertions",
    "get_current_oncall_users",
    "get_dashboard_by_uid",
    "get_dashboard_panel_queries",
    "get_dashboard_property",
    "get_dashboard_summary",
    "get_datasource",
    "get_incident",
    "get_oncall_shift",
    "get_panel_image",
    "get_query_examples",
    "get_sift_analysis",
    "get_sift_investigation",
    "get_tempo_trace",
    "get_tempo_traceql_docs",
    "list_alert_groups",
    "list_cloudwatch_dimension_values",
    "list_cloudwatch_dimensions",
    "list_cloudwatch_metrics",
    "list_cloudwatch_namespaces",
    "list_dashboard_versions",
    "list_datasources",
    "list_incident_custom_fields",
    "list_incidents",
    "list_loki_label_names",
    "list_loki_label_values",
    "list_oncall_schedules",
    "list_oncall_teams",
    "list_oncall_users",
    "list_prometheus_label_names",
    "list_prometheus_label_values",
    "list_prometheus_metric_metadata",
    "list_prometheus_metric_names",
    "list_pyroscope_label_names",
    "list_pyroscope_label_values",
    "list_pyroscope_profile_types",
    "list_sift_investigations",
    "list_sql_databases",
    "list_sql_tables",
    "list_tempo_attribute_names",
    "list_tempo_attribute_values",
    "query_cloudwatch",
    "query_elasticsearch",
    "query_loki_logs",
    "query_loki_patterns",
    "query_loki_stats",
    "query_prometheus",
    "query_prometheus_histogram",
    "query_pyroscope",
    "query_tempo_metrics",
    "search_dashboards",
    "search_folders",
    "search_tempo_traces",
    "run_panel_query",
    "grafana-query-logs",
    "grafana-list-metrics",
    "grafana-query-metrics",
  ],
  healthCheck: { name: "search_dashboards", params: { query: "" } },
  credentialFields: [
    { name: "url", label: "Grafana URL", type: "text", placeholder: "https://your-grafana.example.com" },
    { name: "token", label: "Service Account Token", type: "password", placeholder: "glsa_xxxxxxxxxxxxxxxxxxxx" },
  ],
  buildCommand(credentials) {
    // As the server reads it: trimmed, and https when no scheme is given.
    const given = String(credentials["url"] ?? "").trim();
    const url = /^https?:\/\//i.test(given) ? given : `https://${given}`;
    const token = credentials["token"] as string;
    return {
      cmd: "uvx",
      args: [`mcp-grafana==${GRAFANA_MCP_VERSION}`, "--enabled-tools", GRAFANA_ENABLED_TOOLS],
      env: {
        GRAFANA_URL: url,
        GRAFANA_SERVICE_ACCOUNT_TOKEN: token,
      },
      connectsTo: [url],
    };
  },
};
