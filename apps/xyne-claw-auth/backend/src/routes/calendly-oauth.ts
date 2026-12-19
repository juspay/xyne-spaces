import { createMcpOAuthProvider } from "../lib/mcp-oauth-provider.js";

const { router, callbackRouter, provider } = createMcpOAuthProvider({
  type: "calendly",
  label: "Calendly",
  registerUrl: "https://calendly.com/oauth/register",
  authUrl: "https://calendly.com/oauth/authorize",
  tokenUrl: "https://calendly.com/oauth/token",
  confidential: false,
  server: {
    name: "Calendly",
    url: "https://mcp.calendly.com",
    description: "Calendly scheduling integration — manage event types, availability, and bookings.",
  },
});

export const calendlyOAuthRouter = router;
export const calendlyCallbackRouter = callbackRouter;
export const calendlyOAuthProvider = provider;
