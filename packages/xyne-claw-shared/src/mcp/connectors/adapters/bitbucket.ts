import type { StdioMcpAdapter } from "../types.js";
import { bitbucketBaseUrl, DEFAULT_BITBUCKET_BASE_URL } from "../../connector-tools/bitbucket.js";

export { DEFAULT_BITBUCKET_BASE_URL };


export const bitbucketAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "bitbucket",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "list_pull_requests",
    "list_pr_tasks",
    "list_pr_commits",
    "list_branch_commits",
    "get_commit_detail",
    "list_branches",
    "get_branch",
    "list_directory_content",
    "get_file_content",
    "get_file_blame",
    "search_files",
    "search_code",
    "find_in_files",
    "search_repositories",
    "list_projects",
    "list_repositories",
    "get_pull_request",
    "get_pull_request_diff",
    "get-pr-comments",
    "list-pull-requests",
    "get-pr-template",
  ],
  healthCheck: { name: "list_projects", params: { limit: 1, start: 0 } },
  writeTools: ["merge_pull_request"],
  credentialFields: [
    { name: "username", label: "Bitbucket Username", type: "text", placeholder: "your-username" },
    { name: "token", label: "Bitbucket Token", type: "password", placeholder: "Enter your Bitbucket access token" },
  ],
  buildCommand(credentials) {
    const username = credentials["username"] as string;
    const token = credentials["token"] as string;
    // Always the deployment's server (BITBUCKET_BASE_URL); a stored per-connection baseUrl is ignored.
    const baseUrl = bitbucketBaseUrl();
    return {
      cmd: "npx",
      connectsTo: [],
      args: ["-y", "@nexus2520/bitbucket-mcp-server@2.2.0"],
      env: {
        BITBUCKET_USERNAME: username,
        BITBUCKET_TOKEN: token,
        BITBUCKET_BASE_URL: baseUrl,
      },
    };
  },
};
