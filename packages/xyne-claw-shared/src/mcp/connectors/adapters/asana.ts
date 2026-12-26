import type { StdioMcpAdapter } from "../types.js";

export const asanaAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "asana",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "asana_list_workspaces",
    "asana_search_projects",
    "asana_get_my_tasks",
    "asana_search_tasks",
    "asana_get_task",
    "asana_get_task_stories",
    "asana_get_project",
    "asana_get_project_task_counts",
    "asana_get_project_sections",
    "asana_get_tasks_for_project",
    "asana_get_subtasks",
    "asana_get_multiple_tasks_by_gid",
    "asana_get_project_status",
    "asana_get_project_statuses",
    "asana_get_tags_for_task",
    "asana_get_tags_for_workspace",
    "asana_get_tag",
    "asana_get_tasks_for_tag",
  ],
  healthCheck: { name: "asana_list_workspaces", params: {} },
  writeTools: [
    "asana_create_task", "asana_update_task", "asana_delete_task",
    "asana_create_project", "asana_update_project", "asana_delete_project",
    "asana_add_task_to_project", "asana_remove_task_from_project",
    "asana_create_section", "asana_update_section", "asana_delete_section",
    "asana_add_task_comment",
  ],
  credentialFields: [
    { name: "accessToken", label: "Asana Personal Access Token", type: "password", placeholder: "1/1234567890:abcdef..." },
  ],
  buildCommand(credentials) {
    const accessToken = credentials["accessToken"] as string;

    return {
      cmd: "npx",
      connectsTo: [],
      args: ["-y", "@roychri/mcp-server-asana@1.8.0"],
      env: {
        ASANA_ACCESS_TOKEN: accessToken,
      },
    };
  },
};
