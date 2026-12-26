import type { StdioMcpAdapter } from "../types.js";

export const githubAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "github",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "get_commit",
    "get_file_contents",
    "get_label",
    "get_latest_release",
    "get_me",
    "get_team_members",
    "get_teams",
    "issue_read",
    "list_branches",
    "list_commits",
    "list_issue_fields",
    "list_issue_types",
    "list_issues",
    "list_pull_requests",
    "list_releases",
    "list_repository_collaborators",
    "list_tags",
    "search_code",
    "search_commits",
    "search_issues",
    "search_pull_requests",
    "search_repositories",
    "search_users",
    "ui_get",
    "get_release_by_tag",
    "get_tag",
    "pull_request_read",
    "github-list-stargazers",
    "github-star-history",
    "github-stargazer-profiles",
    "github-repo-traffic",
    "github-repo-snapshot",
    "github-list-forks",
    "github-release-downloads",
    "github-repo-activity",
    "github-community-pulse",
    "github-compare-repos",
  ],
  healthCheck: { name: "search_repositories", params: { query: "test" } },
  writeTools: [
    "create_repository",
    "merge_pull_request",
  ],
  credentialFields: [
    { name: "token", label: "GitHub Personal Access Token", type: "password", placeholder: "ghp_xxxxxxxxxxxxxxxxxxxx" },
  ],
  buildCommand(credentials) {
    const token = credentials["token"] as string;

    return {
      cmd: "github-mcp-server",
      connectsTo: [],
      args: ["stdio"],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: token },
    };
  },
};
