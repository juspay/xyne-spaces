/** What a person whose org is closed, or who has left it, is told wherever they reach Claw. */
export const NOT_IN_ORG_TEXT = "Your account isn't in an active organization in Claw. Ask an organization admin to add you.";

export const unregisteredUserTemplate = (dashboardUrl: string): string => `Hi! You are currently not enrolled in the system.

To get started:
1. Go to [XyneClaw Dashboard](${dashboardUrl.replace(/\/+$/, "")}/claw) and log in using your **Xyne Spaces** account
2. Click on **Connect with Spaces** to add Xyne Spaces as your MCP

Once connected, I'll start working for you!

You can also configure additional MCPs like **Kibana**, **Grafana**, and **Bitbucket** for even more capabilities, and use specialized agents like **Program Manager** and **Xyne Doctor**.`;
export const SUPPORTED_PROVIDERS = ["litellm", "copilot"] as const;
export type Provider = typeof SUPPORTED_PROVIDERS[number];
