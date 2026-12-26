import type { StdioMcpAdapter } from "../types.js";

export const amplitudeAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "amplitude",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [],
  healthCheck: {
    name: "amplitude_track_event",
    params: { event_name: "mcp_health_check", device_id: "xyne-health-check" },
  },
  writeTools: [
    "amplitude_track_event",
    "amplitude_track_pageview",
    "amplitude_track_signup",
    "amplitude_set_user_properties",
    "amplitude_track_revenue",
  ],
  credentialFields: [
    {
      name: "apiKey",
      label: "Amplitude API Key",
      type: "password",
      placeholder: "Your Amplitude project API key",
    },
  ],
  buildCommand(credentials) {
    const apiKey = credentials["apiKey"] as string;
    return {
      cmd: "npx",
      connectsTo: [],
      args: ["-y", "amplitude-mcp-server@1.0.2", "--api-key", apiKey],
      env: {},
    };
  },
};
