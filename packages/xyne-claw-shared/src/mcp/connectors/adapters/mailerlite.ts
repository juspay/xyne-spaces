import type { HttpMcpAdapter } from "../types.js";

/**
 * MailerLite MCP adapter.
 *
 * MailerLite MCP is a fully hosted HTTP endpoint at https://mcp.mailerlite.com/mcp.
 * Auth: OAuth 2.0 (login flow via MailerLite).
 * The stored credentials contain { accessToken, refreshToken, expires }.
 * We pass the access token as a Bearer header.
 *
 * Docs: https://developers.mailerlite.com/mcp/
 */
export const mailerliteAdapter: HttpMcpAdapter = {
  transport: "http",
  type: "mailerlite",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  // From the vendor's published tool list (the hosted server lists tools only with credentials).
  readTools: [
    "get_auth_status",
    "get_subscriber",
    "list_subscribers",
    "get_subscriber_activity",
    "get_subscriber_count",
    "get_campaign",
    "list_campaigns",
    "get_campaign_subscribers",
    "get_campaign_links",
    "get_campaign_link_recipients",
    "list_campaign_languages",
    "list_timezones",
    "get_group_subscribers",
    "list_segments",
    "get_segment",
    "get_segment_subscribers",
    "list_fields",
    "list_forms",
    "get_form",
    "get_form_subscribers",
    "list_automations",
    "get_automation_stats",
    "get_automation_activity",
    "get_automation_build_guide",
    "get_automation_email",
    "discover_automation_templates",
    "list_email_templates",
    "list_form_templates",
    "validate_email_content",
    "validate_subject_lines",
    "read_ecommerce_data",
    "get_ecommerce_report",
    "list_webhooks",
    "get_webhook",
    "search",
    "fetch",
    "list_resources",
    "get_dashboard_link",
    "search_developer_docs",
    "read_developer_docs_page",
  ],
  // No form fields — connection is created exclusively via the OAuth flow.
  credentialFields: [],
  // get_auth_status is the canonical MailerLite health probe.
  healthCheck: { name: "get_auth_status", params: {} },
  writeTools: [
    "add_subscriber",
    "update_subscriber",
    "delete_subscriber",
    "forget_subscriber",
    "create_campaign",
    "update_campaign",
    "delete_campaign",
    "schedule_campaign",
    "cancel_campaign",
    "create_group",
    "update_group",
    "delete_group",
    "assign_subscriber_to_group",
    "unassign_subscriber_from_group",
    "import_subscribers_to_group",
    "create_webhook",
    "update_webhook",
    "delete_webhook",
    "update_segment",
    "delete_segment",
    "create_automation",
    "delete_automation",
    "update_form",
    "delete_form",
  ],
  buildHttpUrl(credentials) {
    return {
      url: "https://mcp.mailerlite.com/mcp",
      headers: {
        Authorization: "Bearer " + String(credentials["accessToken"] ?? ""),
      },
    };
  },
};
