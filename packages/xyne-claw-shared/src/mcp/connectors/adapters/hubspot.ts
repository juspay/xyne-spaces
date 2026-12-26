import type { StdioMcpAdapter } from "../types.js";

export const hubspotAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "hubspot",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "hubspot-get-user-details",
    "hubspot-list-objects",
    "hubspot-search-objects",
    "hubspot-get-association-definitions",
    "hubspot-list-associations",
    "hubspot-batch-read-objects",
    "hubspot-list-properties",
    "hubspot-get-property",
    "hubspot-get-engagement",
    "hubspot-get-schemas",
    "hubspot-list-workflows",
    "hubspot-get-workflow",
    "hubspot-get-link",
    "hubspot-generate-feedback-link",
  ],
  healthCheck: { name: "hubspot-get-user-details", params: {} },
  writeTools: [
    "hubspot-batch-create-objects",
    "hubspot-batch-update-objects",
    "hubspot-batch-create-associations",
    "hubspot-create-engagement",
    "hubspot-update-engagement",
    "hubspot-create-property",
    "hubspot-update-property",
  ],
  credentialFields: [
    {
      name: "privateAppAccessToken",
      label: "HubSpot Private App Access Token",
      type: "password",
      placeholder: "pat-...",
    },
  ],
  buildCommand(credentials) {
    const token = (credentials["privateAppAccessToken"] ??
      credentials["hubspotPersonalAccessToken"]) as string;
    return {
      cmd: "npx",
      connectsTo: [],
      args: ["-y", "@hubspot/mcp-server@0.4.0"],
      env: {
        PRIVATE_APP_ACCESS_TOKEN: token,
      },
    };
  },
};
