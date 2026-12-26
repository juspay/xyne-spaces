import { BUILTIN_SERVER_CMD } from "../../protocol.js";
import type { StdioMcpAdapter } from "../types.js";

/**
 * Jenkins CI connector. Replaces the former built-in `custom:jenkins` tool
 * (packages/xyne-claw-shared/src/tools/jenkins) whose credentials came from
 * process.env / agent-config and threw a raw error when unset — the failure
 * mode behind the "error on approve" incident.
 *
 * Now a first-class MCP connector, following the same in-repo stdio pattern as
 * xyne-spaces-app-tools: per-connection credentials are stored encrypted, decrypted
 * server-side, injected as env vars into a spawned in-repo server, and verified
 * at connect time by the `jenkins_check_connection` health check. No external
 * npm binary is spawned — the toolset lives in this repo.
 *
 * `jenkins_trigger_build` is the only write tool, so triggering a build always
 * requires user approval; reads (status/list/logs) run autonomously.
 */
export const jenkinsAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "jenkins",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "jenkins_check_connection",
    "jenkins_get_build_status",
    "jenkins_list_builds",
    "jenkins_get_build_logs",
  ],
  healthCheck: { name: "jenkins_check_connection", params: {} },
  writeTools: ["jenkins_trigger_build"],
  credentialFields: [
    { name: "username", label: "Jenkins Username", type: "text", placeholder: "svc-jenkins" },
    { name: "token", label: "Jenkins API Token", type: "password", placeholder: "" },
    {
      name: "baseUrl",
      label: "Jenkins Base URL",
      type: "text",
      placeholder: "https://jenkins.internal.example.com",
    },
    {
      name: "jobPath",
      label: "Jenkins Job Path",
      type: "text",
      placeholder: "/job/xyne/job/xyne-spaces",
      optional: true,
    },
  ],
  buildCommand(credentials) {
    const baseUrl = String(credentials["baseUrl"] ?? "").replace(/\/+$/, "");
    return {
      cmd: BUILTIN_SERVER_CMD,
      connectsTo: [],
      args: ["jenkins-server"],
      env: {
        JENKINS_BASE_URL: baseUrl,
        JENKINS_JOB_PATH: String(credentials["jobPath"] ?? ""),
        JENKINS_USERNAME: String(credentials["username"] ?? ""),
        JENKINS_API_TOKEN: String(credentials["token"] ?? ""),
      },
    };
  },
};
