import { Router, type Request, type Response } from "express";
import { sealMcpCredentials } from "./mcp-credential-vault.js";
import { prisma } from "../db.js";
import { type OAuthAuthorizeOptions, type OAuthTokenProvider } from "./oauth-token-endpoint.js";
import { oauthCallback, onOAuthFinish, startOAuth } from "./oauth-state.js";
import { oauthLimiter } from "../middleware/rate-limiters.js";
import { guard } from "../acl/guard.js";
import { self } from "../acl/policies/user.js";
import { asyncHandler, ok, HttpError } from "./http.js";
import { createLogger } from "../logger.js";
import { safeFetch } from "./safe-fetch.js";

export interface ClassicOAuthConfig {
  type: string;
  label: string;
  clientIdEnv: string;
  clientSecretEnv: string;
  authUrl: string | (() => string);
  tokenUrl: string | (() => string);
  scope: string;
  extraAuthParams?: Record<string, string>;
  server: { name: string; url: string; description: string };
}

export interface ClassicOAuthProvider {
  router: Router;
  callbackRouter: Router;
  provider: OAuthTokenProvider;
}

interface ClassicTokens {
  accessToken: string;
  refreshToken: string;
  expires: number;
}

export function createClassicOAuthProvider(config: ClassicOAuthConfig): ClassicOAuthProvider {
  const { type, label } = config;
  const log = createLogger(`${type}-oauth`);

  const resolve = (u: string | (() => string)): string => (typeof u === "function" ? u() : u);

  function getCredentials(): { clientId: string; clientSecret: string } {
    const clientId = process.env[config.clientIdEnv];
    const clientSecret = process.env[config.clientSecretEnv];
    if (!clientId || !clientSecret) {
      throw new Error(`${config.clientIdEnv} and ${config.clientSecretEnv} are required`);
    }
    return { clientId, clientSecret };
  }

  async function ensureServer() {
    const existing = await prisma.mcpServer.findUnique({ where: { type } });
    if (existing) return existing;
    return prisma.mcpServer.create({
      data: { type, name: config.server.name, url: config.server.url, description: config.server.description, isOauth: true },
    });
  }

  async function exchangeCode(code: string, redirectUri: string): Promise<ClassicTokens> {
    const { clientId, clientSecret } = getCredentials();
    const response = await safeFetch(resolve(config.tokenUrl), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      log.error(`[${type}-oauth] Token exchange failed: ${response.status} ${text}`);
      throw new HttpError(502, `${label} token exchange failed`);
    }

    const tokens = (await response.json()) as { access_token: string; refresh_token: string; expires_in: number };
    return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expires: Date.now() + tokens.expires_in * 1000 };
  }

  async function storeTokens(userId: string, creds: ClassicTokens): Promise<void> {
    const server = await ensureServer();
    const sealed = await sealMcpCredentials({ kind: "user", userId, mcpServerId: server.id }, { ...creds });

    const existing = await prisma.userMcpConnection.findFirst({ where: { userId, mcpServerId: server.id } });
    if (existing) {
      await prisma.userMcpConnection.update({ where: { id: existing.id }, data: sealed });
    } else {
      await prisma.userMcpConnection.create({ data: { userId, mcpServerId: server.id, ...sealed } });
    }
  }

  function callbackUri(): string {
    return `${process.env["AUTH_SERVICE_URL"] ?? "http://localhost:3003"}/claw/api/v1/${type}/callback`;
  }

  async function authorize(userId: string, opts: OAuthAuthorizeOptions = {}): Promise<string> {
    const { clientId } = getCredentials();

    const url = new URL(resolve(config.authUrl));
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", callbackUri());
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", config.scope);
    for (const [k, v] of Object.entries(config.extraAuthParams ?? {})) url.searchParams.set(k, v);
    url.searchParams.set("state", await startOAuth(type, userId, opts));
    return url.toString();
  }

  onOAuthFinish(type, async (userId, code) => {
    let creds: ClassicTokens;
    try {
      creds = await exchangeCode(code, callbackUri());
    } catch {
      return { ok: false, error: "token_exchange_failed" };
    }
    await storeTokens(userId, creds);
    return { ok: true };
  });

  const provider: OAuthTokenProvider = {
    serverType: type,
    authorize,
  };

  const router = Router();

  // A person starts only their own sign-in.
  router.post(`/:userId/oauth/${type}/authorize`, guard({ who: ["user"], params: { userId: self } }), oauthLimiter, asyncHandler(async (req: Request<{ userId: string }>, res: Response) => {
    const { userId } = req.params;
    const { returnTo, app } = req.body as { returnTo?: string; app?: unknown };
    ok(res, { authUrl: await authorize(userId, { returnTo, app }) });
  }));

  const callbackRouter = Router();
  // The provider redirects the browser here; the one-time OAuth state names the person.
  callbackRouter.get(`/${type}/callback`, guard({ who: ["public"] }), oauthCallback(type));

  return { router, callbackRouter, provider };
}
