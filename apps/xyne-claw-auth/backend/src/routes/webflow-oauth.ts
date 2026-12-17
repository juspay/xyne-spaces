import { createMcpOAuthProvider } from "../lib/mcp-oauth-provider.js";

const { router, callbackRouter, provider } = createMcpOAuthProvider({
  type: "webflow",
  label: "Webflow",
  registerUrl: "https://mcp.webflow.com/oauth/register",
  authUrl: "https://mcp.webflow.com/oauth/authorize",
  tokenUrl: "https://mcp.webflow.com/oauth/token",
  confidential: false,
  server: {
    name: "Webflow",
    url: "https://mcp.webflow.com/mcp",
    description: "Webflow integration — manage sites, CMS collections, pages, assets, and publish content.",
  },
});

export const webflowOAuthRouter = router;
export const webflowCallbackRouter = callbackRouter;
export const webflowOAuthProvider = provider;
