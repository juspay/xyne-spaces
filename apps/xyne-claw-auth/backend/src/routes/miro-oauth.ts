import { createMcpOAuthProvider } from "../lib/mcp-oauth-provider.js";

const { router, callbackRouter, provider } = createMcpOAuthProvider({
  type: "miro",
  label: "Miro",
  registerUrl: "https://mcp.miro.com/register",
  authUrl: "https://mcp.miro.com/authorize",
  tokenUrl: "https://mcp.miro.com/token",
  confidential: true,
  scope: "boards:read boards:write",
  server: {
    name: "Miro",
    url: "https://mcp.miro.com/",
    description: "Miro integration — generate diagrams, read board context, create documents, tables, and code widgets.",
  },
});

export const miroOAuthRouter = router;
export const miroCallbackRouter = callbackRouter;
export const miroOAuthProvider = provider;
