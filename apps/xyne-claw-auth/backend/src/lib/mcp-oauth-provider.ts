import { Router } from "express";
import { sealMcpCredentials } from "./mcp-credential-vault.js";
import { randomBytes, createHash } from "node:crypto";
import { prisma } from "../db.js";
import { evictSession } from "../mcp/runner.js";
import { type OAuthAuthorizeOptions, type OAuthTokenProvider } from "./oauth-token-endpoint.js";
import { oauthCallback, onOAuthFinish, startOAuth } from "./oauth-state.js";
import { oauthLimiter } from "../middleware/rate-limiters.js";
import { guard } from "../acl/guard.js";
import { self } from "../acl/policies/user.js";
import { asyncHandler, ok } from "./http.js";
import { createLogger } from "../logger.js";
import { safeFetch } from "./safe-fetch.js";

export interface McpOAuthConfig {
  type: string;
  label: string;
  registerUrl: string;
  authUrl: string;
  tokenUrl: string;
  confidential: boolean;
  scope?: string;
  dcrScope?: string;
  clientName?: string;
  server: {
    name: string;
    url: string;
    description: string;
    transport?: string;
  };
}

export interface McpOAuthProvider {
  router: Router;
  callbackRouter: Router;
  provider: OAuthTokenProvider;
}

interface StoredTokens {
  clientId: string;
  clientSecret?: string | undefined;
  accessToken: string;
  refreshToken: string;
  expires: number;
}

/** What a sign-in keeps between authorize and finish (lib/oauth-state.ts), server-side only. */
interface FlowSecrets {
  clientId: string;
  clientSecret?: string | undefined;
  codeVerifier: string;
  redirectUri: string;
}

export function createMcpOAuthProvider(config: McpOAuthConfig): McpOAuthProvider {
  const { type, label, registerUrl, authUrl, tokenUrl, confidential } = config;
  const clientName = config.clientName ?? "Xyne Claw";
  const log = createLogger(`${type}-oauth`);

  function generateCodeVerifier(): string {
    return randomBytes(32).toString("base64url");
  }

  function deriveCodeChallenge(verifier: string): string {
    return createHash("sha256").update(verifier).digest("base64url");
  }

  async function registerClient(redirectUri: string): Promise<{ clientId: string; clientSecret?: string | undefined }> {
    const res = await safeFetch(registerUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: confidential ? "client_secret_post" : "none",
        ...(config.dcrScope ? { scope: config.dcrScope } : {}),
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${label} DCR failed (${res.status}): ${text}`);
    }

    const data = (await res.json()) as { client_id: string; client_secret?: string };
    return confidential
      ? { clientId: data.client_id, clientSecret: data.client_secret }
      : { clientId: data.client_id };
  }

  async function ensureServer() {
    const existing = await prisma.mcpServer.findUnique({ where: { type } });
    if (existing) return existing;
    return prisma.mcpServer.create({
      data: {
        type,
        name: config.server.name,
        url: config.server.url,
        description: config.server.description,
        transport: config.server.transport ?? "http",
        isOauth: true,
      },
    });
  }

  function tokenExchangeBody(params: { clientId: string; clientSecret?: string | undefined; code: string; codeVerifier: string; redirectUri: string }): URLSearchParams {
    const body = new URLSearchParams({ grant_type: "authorization_code", client_id: params.clientId });
    if (confidential && params.clientSecret) body.set("client_secret", params.clientSecret);
    body.set("code", params.code);
    body.set("code_verifier", params.codeVerifier);
    body.set("redirect_uri", params.redirectUri);
    return body;
  }

  async function storeTokens(userId: string, clientId: string, clientSecret: string | undefined, accessToken: string, refreshToken: string, expiresIn: number): Promise<void> {
    const creds: StoredTokens = {
      clientId,
      ...(confidential ? { clientSecret } : {}),
      accessToken,
      refreshToken,
      expires: Date.now() + expiresIn * 1000,
    };

    const server = await ensureServer();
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

    // The catalog picks the tools up from the first run's listing or a signed list on the
    // connections screen: claw-auth doesn't use the credential after sealing it.
    await evictSession(userId, type).catch(() => {});
  }

  async function authorize(userId: string, opts: OAuthAuthorizeOptions = {}): Promise<string> {
    const redirectUri = `${process.env["AUTH_SERVICE_URL"] ?? "http://localhost:3003"}/claw/api/v1/${type}/callback`;
    const { clientId, clientSecret } = await registerClient(redirectUri);
    const codeVerifier = generateCodeVerifier();
    const secrets: FlowSecrets = { clientId, ...(confidential ? { clientSecret } : {}), codeVerifier, redirectUri };

    const url = new URL(authUrl);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("code_challenge", deriveCodeChallenge(codeVerifier));
    url.searchParams.set("code_challenge_method", "S256");
    if (config.scope !== undefined) url.searchParams.set("scope", opts.scope ?? config.scope);
    url.searchParams.set("state", await startOAuth(type, userId, opts, { ...secrets }));
    return url.toString();
  }

  onOAuthFinish(type, async (userId, code, extra) => {
    const { clientId, clientSecret, codeVerifier, redirectUri } = extra as unknown as FlowSecrets;
    const tokenRes = await safeFetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: tokenExchangeBody({ clientId, clientSecret, code, codeVerifier, redirectUri }),
    });
    if (!tokenRes.ok) {
      log.error(`[${type}-oauth] token exchange failed for user ${userId}: ${tokenRes.status} ${await tokenRes.text()}`);
      return { ok: false, error: "token_exchange_failed" };
    }
    const tokens = (await tokenRes.json()) as { access_token: string; refresh_token: string; expires_in: number };
    await storeTokens(userId, clientId, clientSecret, tokens.access_token, tokens.refresh_token, tokens.expires_in);
    return { ok: true };
  });

  const provider: OAuthTokenProvider = {
    serverType: type,
    authorize,
  };

  const router = Router();

  // A person starts only their own sign-in.
  router.post(`/:userId/oauth/${type}/authorize`, guard({ who: ["user"], params: { userId: self } }), oauthLimiter, asyncHandler(async (req, res) => {
    const { userId } = req.params as { userId: string };
    const { scope, returnTo, app } = req.body as { scope?: string; returnTo?: string; app?: unknown };
    ok(res, { authUrl: await authorize(userId, { scope, returnTo, app }) });
  }));

  const callbackRouter = Router();
  // The provider redirects the browser here; the one-time OAuth state names the person.
  callbackRouter.get(`/${type}/callback`, guard({ who: ["public"] }), oauthCallback(type));

  return { router, callbackRouter, provider };
}
