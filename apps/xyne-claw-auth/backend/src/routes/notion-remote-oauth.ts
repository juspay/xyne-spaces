import { createMcpOAuthProvider } from "../lib/mcp-oauth-provider.js";

const { router, callbackRouter, provider } = createMcpOAuthProvider({
  type: "notion-remote",
  label: "Notion",
  registerUrl: "https://mcp.notion.com/register",
  authUrl: "https://mcp.notion.com/authorize",
  tokenUrl: "https://mcp.notion.com/token",
  confidential: false,
  scope: "default",
  server: {
    name: "Notion",
    url: "https://mcp.notion.com/mcp",
    description:
      "Notion integration — search and fetch pages, query data sources, manage pages, databases, views and comments.",
  },
});

export const notionRemoteOAuthRouter = router;
export const notionRemoteCallbackRouter = callbackRouter;
export const notionRemoteOAuthProvider = provider;
