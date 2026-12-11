import type { StdioMcpAdapter } from "../types.js";

export const mondayAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "monday",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "get_board_items_page",
    "get_updates",
    "get_board_schema",
    "get_board_activity",
    "get_board_info",
    "get_full_board_data",
    "list_users_and_teams",
    "check_template_status",
    "get_form",
    "all_api_read",
    "get_graphql_schema",
    "get_column_type_info",
    "get_type_details",
    "fetch_custom_activity",
    "read_docs",
    "workspace_info",
    "list_workspaces",
    "all_widgets_schema",
    "board_insights",
    "search",
    "get_user_context",
    "get_assets",
    "get_object_schemas",
    "fetch_file_content",
    "list_automations",
    "get_automation_runs",
    "get_automation_statistics",
    "get_monday_knowledge",
    "get_monday_dev_sprints_boards",
    "get_sprints_metadata",
    "get_sprint_summary",
  ],
  healthCheck: { name: "__list_tools__", params: {} },
  credentialFields: [
    { name: "apiKey", label: "monday.com API Token", type: "password", placeholder: "Developers → My access tokens" },
  ],
  writeTools: [],
  buildCommand(credentials) {
    return {
      cmd: "npx",
      args: [
        "-y",
        "@mondaydotcomorg/monday-api-mcp@3.3.1",
        "-t",
        credentials["apiKey"] as string,
        "--enable-dynamic-api-tools",
        "true",
      ],
      env: {},
    };
  },
};
