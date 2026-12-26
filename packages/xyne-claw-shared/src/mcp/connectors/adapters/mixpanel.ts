import type { StdioMcpAdapter } from "../types.js";

export const mixpanelAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "mixpanel",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "get_today_top_events",
    "get_top_events",
    "query_insights_report",
    "query_funnel_report",
    "list_saved_funnels",
    "list_saved_cohorts",
    "query_retention_report",
    "query_segmentation_sum",
    "query_profiles",
    "query_frequency_report",
    "query_segmentation_report",
    "query_segmentation_bucket",
    "query_segmentation_average",
    "profile_event_activity",
    "aggregate_event_counts",
    "aggregated_event_property_values",
    "custom_jql",
    "top_event_properties",
    "top_event_property_values",
  ],
  healthCheck: { name: "get_top_events", params: {} },
  credentialFields: [
    {
      name: "serviceAccountUserName",
      label: "Service Account Username",
      type: "text",
      placeholder: "service-account.xxxx.mp-service-account",
    },
    {
      name: "serviceAccountPassword",
      label: "Service Account Password",
      type: "password",
      placeholder: "Your Mixpanel service account secret",
    },
    {
      name: "projectId",
      label: "Project ID",
      type: "text",
      placeholder: "Your Mixpanel project ID (numeric)",
    },
  ],
  buildCommand(credentials) {
    const username = credentials["serviceAccountUserName"] as string;
    const password = credentials["serviceAccountPassword"] as string;
    const projectId = credentials["projectId"] as string;
    return {
      cmd: "npx",
      connectsTo: [],
      args: ["-y", "@mercuryml/mcp-mixpanel@1.0.9"],
      env: {
        SERVICE_ACCOUNT_USER_NAME: username,
        SERVICE_ACCOUNT_PASSWORD: password,
        DEFAULT_PROJECT_ID: projectId,
      },
    };
  },
};
