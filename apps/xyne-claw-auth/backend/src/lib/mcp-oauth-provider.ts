import { Router } from "express";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { evictSession } from "../mcp/runner.js";
import { connectionActor, DataPlaneError, finishConnectorGrant, startConnectorGrant } from "./data-plane.js";
import { mcpUserScope, sealedColumns } from "./mcp-credential-vault.js";
import { type OAuthAuthorizeOptions, type OAuthTokenProvider } from "./oauth-token-endpoint.js";
import { DeviceSignature } from "./transit.js";
import { oauthCallback, onOAuthFinish, startOAuth } from "./oauth-state.js";
import { oauthLimiter } from "../middleware/rate-limiters.js";
import { guard } from "../acl/guard.js";
import { self } from "../acl/policies/user.js";
import { asyncHandler, HttpError, ok } from "./http.js";
import { createLogger } from "../logger.js";

/**
 * A connector people sign in to. How (its URLs, scopes and client) is the data plane's
 * (plane/oauth.rs PROVIDERS): it holds the verifier, client secret and tokens.
 */
export interface McpOAuthConfig {
  type: string;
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

export function createMcpOAuthProvider(config: McpOAuthConfig): McpOAuthProvider {
  const { type } = config;
  const log = createLogger(`${type}-oauth`);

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

  async function grantFor(userId: string) {
    const [actor, server] = await Promise.all([connectionActor(userId), ensureServer()]);
    return { actor, server, credential: mcpUserScope(actor.orgId, userId, server.id) };
  }

  async function authorize(userId: string, opts: OAuthAuthorizeOptions): Promise<string> {
    return startOAuth(type, userId, opts, async (canonicalUserId, state) => {
      const { actor, credential } = await grantFor(canonicalUserId);
      return startConnectorGrant(actor, credential, { serverType: type, deviceSignature: opts.deviceSignature, redirectUri: `${CONFIG.selfUrl.replace(/\/+$/, "")}/claw/api/v1/${type}/callback`, state });
    });
  }

  onOAuthFinish(type, async (userId, code, flow) => {
    const { actor, credential, server } = await grantFor(userId);
    let ciphertext: string;
    try {
      ciphertext = await finishConnectorGrant(actor, credential, { serverType: type, flow, code });
    } catch (err) {
      if (!(err instanceof DataPlaneError)) throw err;
      log.error(`[${type}-oauth] sign-in failed for user ${userId}: ${err.message}`);
      return { ok: false, error: (err.reason ?? "token-exchange-failed").replaceAll("-", "_") };
    }
    // Saved first; the connections screen then checks it and lists its tools.
    const sealed = sealedColumns(ciphertext);
    await prisma.userMcpConnection.upsert({
      where: { userId_mcpServerId: { userId, mcpServerId: server.id } },
      create: { userId, mcpServerId: server.id, ...sealed },
      update: sealed,
    });
    await evictSession(userId, type).catch(() => {});
    return { ok: true };
  });

  const provider: OAuthTokenProvider = { serverType: type, authorize };

  const router = Router();

  // A person starts only their own sign-in.
  router.post(`/:userId/oauth/${type}/authorize`, guard({ who: ["user"], params: { userId: self } }), oauthLimiter, asyncHandler(async (req, res) => {
    const { userId } = req.params as { userId: string };
    const { returnTo, app, deviceSignature } = req.body ?? {};
    if (!DeviceSignature.safeParse(deviceSignature).success) throw new HttpError(403, "Connect from an approved browser.");
    ok(res, { authUrl: await authorize(userId, { returnTo, app, deviceSignature }) });
  }));

  const callbackRouter = Router();
  // The provider redirects the browser here; the one-time OAuth state names the person.
  callbackRouter.get(`/${type}/callback`, guard({ who: ["public"] }), oauthCallback(type));

  return { router, callbackRouter, provider };
}
