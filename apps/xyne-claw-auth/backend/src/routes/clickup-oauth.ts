import { createMcpOAuthProvider } from "../lib/mcp-oauth-provider.js";

const { router, callbackRouter, provider } = createMcpOAuthProvider({
  type: "clickup",
  label: "ClickUp",
  registerUrl: "https://mcp.clickup.com/oauth/register",
  authUrl: "https://mcp.clickup.com/oauth/authorize",
  tokenUrl: "https://mcp.clickup.com/oauth/token",
  confidential: false,
  server: {
    name: "ClickUp",
    url: "https://mcp.clickup.com/mcp",
    description:
      "Cloud-based, all-in-one productivity and project management platform — tasks, docs, goals, and chat.",
  },
});

export const clickupOAuthRouter = router;
export const clickupCallbackRouter = callbackRouter;
export const clickupOAuthProvider = provider;
