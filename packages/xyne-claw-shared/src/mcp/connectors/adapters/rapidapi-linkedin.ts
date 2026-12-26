import { BUILTIN_SERVER_CMD } from "../../protocol.js";
import type { StdioMcpAdapter } from "../types.js";

// Runs as `xyne-mcp-server linkedin-rapidapi-server`.
export const rapidApiLinkedInAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "rapidapi-linkedin",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "linkedin_get_profile",
    "linkedin_get_company",
    "linkedin_search_employees",
    "linkedin_get_profile_posts",
    "linkedin_search_people",
    "linkedin_get_profile_connections",
    "linkedin_search_employees_advanced",
    "linkedin_big_search_employee",
    "linkedin_search_by_sales_nav_url",
    "linkedin_check_search_status",
    "linkedin_get_search_results",
  ],
  credentialFields: [
    {
      name: "apiKey",
      label: "X-RapidAPI-Key",
      type: "password",
      placeholder: "your-rapidapi-key",
    },
  ],
  healthCheck: {
    name: "linkedin_get_profile",
    params: { linkedin_url: "https://www.linkedin.com/in/williamhgates" },
  },
  writeTools: [],
  buildCommand(credentials) {
    const apiKey = credentials["apiKey"] as string;
    return {
      cmd: BUILTIN_SERVER_CMD,
      connectsTo: [],
      args: ["linkedin-rapidapi-server"],
      env: {
        RAPIDAPI_KEY: apiKey,
      },
    };
  },
};
