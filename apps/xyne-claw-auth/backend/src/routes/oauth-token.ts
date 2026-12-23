/**
 * The OAuth connectors, by server type: which connectors are OAuth and how to start their
 * sign-in. The data plane signs in and opens connections; claw-auth has no token route.
 */

import { createMcpOAuthProvider, type McpOAuthConfig } from "../lib/mcp-oauth-provider.js";
import type { OAuthTokenProvider } from "../lib/oauth-token-endpoint.js";
import { isOAuthServer } from "../lib/oauth-server-types.js";

/** The catalog row each one registers when it has none. */
const SERVERS: Record<string, McpOAuthConfig["server"]> = {
  google: { name: "Google", url: "", description: "Google OAuth integration (Gmail, Calendar, Contacts, Tasks, Drive)", transport: "stdio" },
  microsoft: { name: "Microsoft", url: "", description: "Microsoft OAuth integration (Outlook, Calendar, Contacts, To Do, OneDrive, Teams)", transport: "stdio" },
  docusign: { name: "DocuSign", url: "", description: "DocuSign eSignature integration — send, sign, and manage documents and envelopes." },
  egnyte: { name: "Egnyte", url: "https://mcp-server.egnyte.com/mcp", description: "Egnyte content platform — search, manage, and collaborate on files and folders." },
  miro: { name: "Miro", url: "https://mcp.miro.com/", description: "Miro integration — generate diagrams, read board context, create documents, tables, and code widgets." },
  calendly: { name: "Calendly", url: "https://mcp.calendly.com", description: "Calendly scheduling integration — manage event types, availability, and bookings." },
  jotform: { name: "JotForm", url: "https://mcp.jotform.com", description: "JotForm integration — build forms, capture submissions, and manage your workspace." },
  wix: { name: "Wix", url: "https://mcp.wix.com/mcp", description: "Wix integration — manage sites, CMS collections, pages, assets, and publish content." },
  webflow: { name: "Webflow", url: "https://mcp.webflow.com/mcp", description: "Webflow integration — manage sites, CMS collections, pages, assets, and publish content." },
  clickup: { name: "ClickUp", url: "https://mcp.clickup.com/mcp", description: "Cloud-based, all-in-one productivity and project management platform — tasks, docs, goals, and chat." },
  mailerlite: { name: "MailerLite", url: "https://mcp.mailerlite.com/mcp", description: "MailerLite integration — manage email campaigns, subscribers, groups, automations, and forms." },
  attio: { name: "Attio", url: "https://mcp.attio.com/mcp", description: "Attio integration — manage CRM records, contacts, companies, deals, tasks, notes, and meetings." },
  honeycomb: { name: "Honeycomb", url: "https://mcp.honeycomb.io/mcp", description: "Honeycomb observability — query traces, investigate anomalies, monitor SLOs and Triggers." },
  customerio: { name: "Customer.io", url: "https://mcp.customer.io/mcp", description: "Customer.io — generate segments, inspect customer profiles, search your workspace, and analyze campaigns using real data." },
  "notion-remote": { name: "Notion", url: "https://mcp.notion.com/mcp", description: "Notion integration — search and fetch pages, query data sources, manage pages, databases, views and comments." },
  "sentry-remote": { name: "Sentry", url: "https://mcp.sentry.dev/mcp", description: "Sentry — search issues, events, traces and logs, inspect stack traces, and triage or resolve issues." },
  "mixpanel-remote": { name: "Mixpanel", url: "https://mcp.mixpanel.com/mcp", description: "Mixpanel product analytics (US region) — run queries, explore events, funnels, retention, cohorts, dashboards, experiments and feature flags." },
  "fireflies-remote": { name: "Fireflies", url: "https://api.fireflies.ai/mcp", description: "Fireflies meeting notes — search meetings, read transcripts, summaries and action items, and share or organise meetings." },
  "atlassian-remote": { name: "Jira", url: "https://mcp.atlassian.com/v1/mcp", description: "Jira & Confluence (Atlassian) — search with JQL, read, create, edit and transition issues, and work with Confluence pages." },
};

export const OAUTH_CONNECTORS = new Map(Object.entries(SERVERS).map(([type, server]) => [type, createMcpOAuthProvider({ type, server })]));

/** Look up an OAuth provider descriptor by its mcpServer.type. */
export function getOAuthProvider(serverType: string): OAuthTokenProvider | undefined {
  return OAUTH_CONNECTORS.get(serverType)?.provider;
}

/**
 * Complete "is this connector OAuth?" predicate — the single source of truth
 * the API/UI should use instead of the static {@link isOAuthServer} set alone.
 *
 * A connector authenticates via OAuth if EITHER:
 *   1. it has a registered {@link OAuthTokenProvider} (all self-serve OAuth
 *      connectors: google, microsoft, calendly, docusign, …), OR
 *   2. it is in the built-in set, or its row says `isOauth`
 *      (set by the OAuth providers when they register their row).
 *
 * `isOAuthServer` alone only recognised google/microsoft, so every self-serve
 * OAuth connector was mislabelled `oauth: false` by the /servers route.
 */
export function isOAuthConnector(serverType: string, isOauth?: boolean): boolean {
  return getOAuthProvider(serverType) !== undefined || isOAuthServer(serverType, isOauth);
}
