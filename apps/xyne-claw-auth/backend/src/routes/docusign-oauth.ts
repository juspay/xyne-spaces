/**
 * DocuSign OAuth routes for xyne-claw-auth.
 *
 * Standard OAuth 2.0 Authorization Code Grant against DocuSign's developer or
 * production identity service. Pattern mirrors Google / Microsoft, with one
 * extra step on callback: we hit /oauth/userinfo to discover the user's
 * accountId + base_uri (DocuSign returns multiple accounts; we pick the
 * default) and store both alongside the tokens.
 *
 * Endpoints:
 *   POST /:userId/oauth/docusign/authorize     → returns consent URL
 *   GET  /docusign/callback                    → browser-redirect callback
 *
 * The sign-in finishes only for the signed-in person who started it (lib/oauth-state.ts).
 */

import { sealMcpCredentials } from "../lib/mcp-credential-vault.js";
import { Router, type Request, type Response } from "express";
import { prisma } from "../db.js";
import { evictSession } from "../mcp/runner.js";
import { pinUserIdParam } from "../middleware/pin-user-id-param.js";
import { type OAuthAuthorizeOptions, type OAuthTokenProvider } from "../lib/oauth-token-endpoint.js";
import {
  DOCUSIGN_AUTH_URL,
  DOCUSIGN_TOKEN_URL,
  DOCUSIGN_USERINFO_URL,
  docuSignBasicAuthHeader,
  getDocuSignClientCredentials,
} from "../lib/docusign-config.js";
import { oauthCallback, onOAuthFinish, startOAuth } from "../lib/oauth-state.js";
import { oauthLimiter } from "../middleware/rate-limiters.js";
import { asyncHandler, ok } from "../lib/http.js";

import { createLogger } from "../logger.js";
import { safeFetch } from "../lib/safe-fetch.js";
import { guard } from "../acl/guard.js";
import { self } from "../acl/policies/runtime.js";
const log = createLogger("docusign-oauth");

const DOCUSIGN_SCOPES = [
  "signature",
  "extended",
  "aow_manage",
  "account_product_read",
].join(" ");

interface DocuSignTokens {
  accessToken: string;
  refreshToken: string;
  accountId: string;
  /** DocuSign per-account API host, e.g. https://na2.docusign.net. Used to route the MCP URL. */
  baseUri: string | undefined;
  expires: number;
}

/** Default callback URI used by both authorize + token-exchange. */
function defaultCallbackUri(): string {
  return `${process.env["AUTH_SERVICE_URL"] ?? "http://localhost:3003"}/claw/api/v1/docusign/callback`;
}

/** Ensures a "docusign" McpServer row exists (its definition is the code adapter). */
export async function ensureDocuSignServer() {
  return prisma.mcpServer.upsert({
    where: { type: "docusign" },
    update: { transport: "http", isOauth: true },
    create: {
      type: "docusign",
      name: "DocuSign",
      url: "",
      description: "DocuSign eSignature integration — send, sign, and manage documents and envelopes.",
      transport: "http",
      isOauth: true,
    },
  });
}

const router = Router();
router.use("/:userId", pinUserIdParam);

// ── Provider descriptor ─────────────────────────────────────────────────────

/** DocuSign's entry in the OAuth connector registry (routes/oauth-token.ts). */
export const docusignOAuthProvider: OAuthTokenProvider = {
  serverType: "docusign",
  authorize: authorizeDocuSign,
};

// ── Authorize endpoint ─────────────────────────────────────────────────────

/** POST /:userId/oauth/docusign/authorize: the DocuSign consent URL. */
router.post("/:userId/oauth/docusign/authorize", oauthLimiter, guard({ who: ["user"], params: { userId: self } }), asyncHandler(async (req: Request<{ userId: string }>, res: Response) => {
  const { returnTo, app } = req.body as { returnTo?: string; app?: unknown };
  ok(res, { authUrl: await authorizeDocuSign(req.params.userId, { returnTo, app }) });
}));

/** The consent URL the route above returns; also `docusignOAuthProvider.authorize`. */
async function authorizeDocuSign(userId: string, opts: OAuthAuthorizeOptions = {}): Promise<string> {
  const { clientId } = getDocuSignClientCredentials();

  const authUrl = new URL(DOCUSIGN_AUTH_URL);
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", defaultCallbackUri());
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", DOCUSIGN_SCOPES);
  authUrl.searchParams.set("state", await startOAuth("docusign", userId, opts));
  return authUrl.toString();
}

/** GET /docusign/callback: DocuSign's redirect back. */
export const docusignCallbackRouter = Router();
// The provider redirects here; the state the sign-in was started with names its person.
docusignCallbackRouter.get("/docusign/callback", guard({ who: ["public"] }), oauthCallback("docusign"));

onOAuthFinish("docusign", async (userId, code) => {
  const result = await exchangeAndStore(userId, code, defaultCallbackUri());
  return result.ok ? { ok: true } : { ok: false, error: result.code };
});

// ── Shared exchange + persist ─────────────────────────────────────────────

type ExchangeResult =
  | { ok: true; accountId: string }
  | { ok: false; code: string };

async function exchangeAndStore(userId: string, code: string, redirectUri: string): Promise<ExchangeResult> {
  const { clientId, clientSecret } = getDocuSignClientCredentials();

  const tokenRes = await safeFetch(DOCUSIGN_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      Authorization: docuSignBasicAuthHeader(clientId, clientSecret),
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    const text = await tokenRes.text();
    log.error(`[docusign-oauth] Token exchange failed: ${tokenRes.status} ${text}`);
    return { ok: false, code: "token_exchange_failed" };
  }

  const tokens = (await tokenRes.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };

  // DocuSign returns one or more accounts on /oauth/userinfo. We pick the
  // default; if a user has multiple accounts they'll need account-picker UX
  // (out of scope here). At minimum, log a warning so we know it happened.
  const userInfoRes = await safeFetch(DOCUSIGN_USERINFO_URL, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });

  if (!userInfoRes.ok) {
    log.error(`[docusign-oauth] userinfo fetch failed: ${userInfoRes.status}`);
    return { ok: false, code: "userinfo_failed" };
  }

  const userInfo = await userInfoRes.json() as {
    sub: string;
    accounts: Array<{ account_id: string; is_default: boolean; base_uri: string }>;
  };

  const account = userInfo.accounts.find(a => a.is_default) ?? userInfo.accounts[0];
  if (!account) {
    log.error(`[docusign-oauth] No account found in userinfo for user ${userId}`);
    return { ok: false, code: "no_account_found" };
  }
  if (userInfo.accounts.length > 1) {
    log.warn(`[docusign-oauth] User ${userId} has ${userInfo.accounts.length} DocuSign accounts; picked ${account.account_id}`);
  }

  await storeDocuSignTokens(
    userId,
    tokens.access_token,
    tokens.refresh_token,
    account.account_id,
    account.base_uri,
    tokens.expires_in,
  );

  return { ok: true, accountId: account.account_id };
}

async function storeDocuSignTokens(
  userId: string,
  accessToken: string,
  refreshToken: string,
  accountId: string,
  baseUri: string | undefined,
  expiresIn: number,
): Promise<void> {
  const creds: DocuSignTokens = {
    accessToken,
    refreshToken,
    accountId,
    baseUri,
    expires: Date.now() + expiresIn * 1000,
  };

  const server = await ensureDocuSignServer();
  const sealed = await sealMcpCredentials({ kind: "user", userId, mcpServerId: server.id }, { ...creds });

  const existing = await prisma.userMcpConnection.findFirst({
    where: { userId, mcpServerId: server.id },
  });

  if (existing) {
    await prisma.userMcpConnection.update({
      where: { id: existing.id },
      data: sealed,
    });
  } else {
    await prisma.userMcpConnection.create({
      data: { userId, mcpServerId: server.id, ...sealed },
    });
  }

  // Token rotation invalidates any cached MCP client for this user. The catalog picks the
  // tools up from a run's listing: claw-auth doesn't use the credential after sealing it.
  await evictSession(userId, "docusign").catch(() => {});
}

export { router as docusignOAuthRouter };
