import type { StdioMcpAdapter } from "../types.js";

// Runs the klaviyo-mcp-server installed in the MCP service image (INSTALLED_UVX).
export const klaviyoAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "klaviyo",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "klaviyo_get_account_details",
    "klaviyo_get_campaigns",
    "klaviyo_get_campaign",
    "klaviyo_get_events",
    "klaviyo_get_lists",
    "klaviyo_get_list",
    "klaviyo_get_metrics",
    "klaviyo_get_metric",
    "klaviyo_get_profiles",
    "klaviyo_get_profile",
    "klaviyo_get_campaign_report",
    "klaviyo_get_flow_report",
    "klaviyo_get_segments",
    "klaviyo_get_segment",
    "klaviyo_get_email_template",
    "klaviyo_get_catalog_items",
    "klaviyo_get_flows",
    "klaviyo_get_flow",
  ],
  healthCheck: { name: "__list_tools__", params: {} },
  credentialFields: [
    { name: "apiKey", label: "Private API Key", type: "password", placeholder: "pk_..." },
  ],
  writeTools: [
    "klaviyo_create_campaign",
    "klaviyo_create_email_template",
    "klaviyo_create_event",
    "klaviyo_create_profile",
    "klaviyo_assign_template_to_campaign_message",
    "klaviyo_subscribe_profile_to_marketing",
    "klaviyo_unsubscribe_profile_from_marketing",
    "klaviyo_update_profile",
    "klaviyo_upload_image_from_file",
    "klaviyo_upload_image_from_url",
  ],
  buildCommand(credentials) {
    return {
      cmd: "uvx",
      connectsTo: [],
      args: ["klaviyo-mcp-server==0.4.2"],
      env: { PRIVATE_API_KEY: credentials["apiKey"] as string },
    };
  },
};
