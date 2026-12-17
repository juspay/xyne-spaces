import { createMcpOAuthProvider } from "../lib/mcp-oauth-provider.js";

const { router, callbackRouter, provider } = createMcpOAuthProvider({
  type: "mailerlite",
  label: "MailerLite",
  registerUrl: "https://mcp.mailerlite.com/register",
  authUrl: "https://mcp.mailerlite.com/authorize",
  tokenUrl: "https://mcp.mailerlite.com/token",
  confidential: false,
  server: {
    name: "MailerLite",
    url: "https://mcp.mailerlite.com/mcp",
    description: "MailerLite integration — manage email campaigns, subscribers, groups, automations, and forms.",
  },
});

export const mailerliteOAuthRouter = router;
export const mailerliteCallbackRouter = callbackRouter;
export const mailerliteOAuthProvider = provider;
