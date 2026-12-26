/**
 * Slack install links. A link starts an ordinary connector sign-in (lib/oauth-state.ts): Slack sends
 * the browser back to /oauth/callback, and the install finishes only in that browser, signed in to
 * Spaces as the admin who started it (routes/oauth.ts). Links are single use and last 10 minutes, so
 * a fresh one is made per click.
 */
import { CONFIG } from "../../config.js";
import { startOAuth } from "../../lib/oauth-state.js";
import { SLACK_OAUTH_TYPE } from "./const.js";
import { SLACK_SCOPES, slackCallbackUri } from "./manifest.js";

/** A fresh single-use install URL for a per-agent app registration, for `userId` to finish. */
export async function createAgentInstallUrl(input: {
  userId: string;
  surfaceAgentId: string;
  clientId: string;
}): Promise<string> {
  // The organization page shows the outcome (?slack_connected / ?slack_error).
  const returnTo = new URL("v3/organizations", CONFIG.frontendUrl).toString();
  return startOAuth(SLACK_OAUTH_TYPE, input.userId, { returnTo }, async (_userId, state) => {
    const url = new URL("https://slack.com/oauth/v2/authorize");
    url.searchParams.set("client_id", input.clientId);
    url.searchParams.set("scope", SLACK_SCOPES.join(","));
    url.searchParams.set("redirect_uri", slackCallbackUri());
    url.searchParams.set("state", state);
    return { flow: input.surfaceAgentId, url: url.toString() };
  });
}
