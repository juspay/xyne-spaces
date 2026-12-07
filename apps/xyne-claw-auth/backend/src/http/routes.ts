import { trackHttpHandler } from '../http-work.js';
import { type Express, type NextFunction, type Request, type Response } from "express";
import { requestLogger } from "../middleware/requestLogger.js";
import { errorMiddleware } from "../lib/http.js";
import { serversRouter } from "../routes/servers.js";
import { connectionsRouter } from "../routes/connections.js";
import { mcpRouter } from "../routes/mcp.js";
import { sdlcRuntimeCredentialsRouter } from "../routes/sdlc-runtime-credentials.js";
import { awakeningRouter } from "../routes/awakening.js";
import { agentProactivityRouter } from "../routes/agent-proactivity.js";
import { runRouter } from "../routes/run.js";
import { runStreamRouter, runStreamInternalRouter } from "../routes/run-stream.js";
import { usersRouter } from "../routes/users.js";
import { spacesSyncRouter } from "../routes/spaces-sync.js";
import { gatewaysRouter } from "../routes/gateways.js";
import { webhookRouter } from "../routes/webhook.js";
import { flowActionRouter } from "../routes/flow-action.js";
import { twinDraftInternalRouter } from "../routes/twin-draft-internal.js";
import { attachmentsInternalRouter } from "../routes/attachments.js";
import { workflowSandboxInternalRouter } from "../routes/workflow-sandbox-internal.js";
import { appConnectorsInternalRouter } from "../routes/app-connectors-internal.js";
import { agentsInternalRouter } from "../routes/agents-internal.js";
import { agentsRouter } from "../routes/agents.js";
import { chainWorkflowsRouter } from "../routes/chain-workflows.js";
import { spacesRouter } from "../routes/spaces.js";
import { toolsRouter } from "../routes/tools.js";
import { researchAgentRouter } from "../routes/research-agent.js";
import { skillsRouter } from "../routes/skills.js";
import { gatewayRegistryUiRouter } from "../routes/gateway-registry-ui.js";
import { knowledgeBaseRouter } from "../routes/knowledge-base.js";
import subagentsRouter from "../routes/subagents.js";
import loopCommandsRouter from "../routes/loop-commands.js";
import sandboxRouter from "../routes/sandbox.js";
import sandboxAccessRouter from "../routes/sandbox-access.js";
import { adminRouter } from "../routes/admin.js";
import { extension } from "./extension.js";
import { adminDigitalTwinRouter } from "../routes/admin-digital-twin.js";
import { adminSandboxReposRouter } from "../routes/admin-sandbox-repos.js";
import { sandboxReposInternalRouter } from "../routes/sandbox-repos-internal.js";
import { sandboxProfilesInternalRouter } from "../routes/sandbox-profiles-internal.js";
import { organizationsRouter } from "../routes/organizations.js";
// TEMPORARY — delete after backfill of agents.signingSecret is complete.
import { adminBackfillSigningSecretsRouter } from "../routes/admin-backfill-signing-secrets.js";
// TEMPORARY — delete this import + its mount + the file once XYNE-66817's
// backfill has run everywhere and `agent.config.designSystem` is dropped.
import { adminBackfillDesignSystemsRouter } from "../routes/admin-backfill-design-systems.js";
import { dashboardRouter } from "../routes/dashboard.js";
import { messagingRouter } from "../surfaces/messaging/routes/index.js";
import { agentChatRouter, agentChatInternalRouter } from "../routes/agent-chat.js";
import { agentWarmRouter, agentWarmInternalRouter } from "../routes/agent-warm.js";
import { artifactAppsRouter } from "../routes/artifact-apps.js";
import { designSystemsRouter } from "../routes/design-systems.js";
import { artifactAppAgentsRouter } from "../routes/artifact-app-agents.js";
// Disabled (Storage SDK)
// import { artifactAppStorageRouter, storageBearerAuthBridge } from "../routes/artifact-app-storage.js";
import { designSharesRouter, publicDesignSharesRouter } from "../routes/design-shares.js";
import { conversationArtifactsRouter } from "../routes/conversation-artifacts.js";
import { sessionsArchiveRouter } from "../routes/sessions-archive.js";
import { surfaceInternalRouter } from "../routes/surface-internal.js";
import { pagePanelRouter } from "../routes/page-panel.js";
import { experimentsInternalRouter } from "../routes/experiments-internal.js";
import { errorPipelineIngestRouter, errorPipelineInternalRouter } from "../routes/error-pipeline.js";
import { connectorsInternalRouter } from "../routes/connectors-internal.js";
import { providersInternalRouter } from "../routes/providers-internal.js";
import { agentCreateCheckRouter } from "../routes/agent-create-check.js";
import { googleOAuthRouter, googleCallbackRouter } from "../routes/google-oauth.js";
import { microsoftOAuthRouter, microsoftCallbackRouter } from "../routes/microsoft-oauth.js";
import { calendlyOAuthRouter, calendlyCallbackRouter } from "../routes/calendly-oauth.js";
import { jotformOAuthRouter, jotformCallbackRouter } from "../routes/jotform-oauth.js";
import { docusignOAuthRouter, docusignCallbackRouter } from "../routes/docusign-oauth.js";
import { egnyteOAuthRouter, egnyteCallbackRouter } from "../routes/egnyte-oauth.js";
import { miroOAuthRouter, miroCallbackRouter } from "../routes/miro-oauth.js";
import { webflowOAuthRouter, webflowCallbackRouter } from "../routes/webflow-oauth.js";
import { clickupOAuthRouter, clickupCallbackRouter } from "../routes/clickup-oauth.js";
import { wixOAuthRouter, wixCallbackRouter } from "../routes/wix-oauth.js";
import { attioOAuthRouter, attioCallbackRouter } from "../routes/attio-oauth.js";
import { mailerliteOAuthRouter, mailerliteCallbackRouter } from "../routes/mailerlite-oauth.js";
import { honeycombOAuthRouter, honeycombCallbackRouter } from "../routes/honeycomb-oauth.js";
import { customerioOAuthRouter, customerioCallbackRouter } from "../routes/customerio-oauth.js";
import { notionRemoteOAuthRouter, notionRemoteCallbackRouter } from "../routes/notion-remote-oauth.js";
import { sentryRemoteOAuthRouter, sentryRemoteCallbackRouter } from "../routes/sentry-remote-oauth.js";
import { mixpanelRemoteOAuthRouter, mixpanelRemoteCallbackRouter } from "../routes/mixpanel-remote-oauth.js";
import { firefliesRemoteOAuthRouter, firefliesRemoteCallbackRouter } from "../routes/fireflies-remote-oauth.js";
import { atlassianRemoteOAuthRouter, atlassianRemoteCallbackRouter } from "../routes/atlassian-remote-oauth.js";
import { oauthTokenRouter } from "../routes/oauth-token.js";
import { rapidApiLinkedInRouter } from "../routes/rapidapi-linkedin.js";
import { scheduledJobsRouter } from "../routes/scheduled-jobs.js";
import { dailyBriefRouter } from "../routes/daily-brief.js";
import { proactiveInboxRouter, gmailPushRouter } from "../routes/proactive-inbox.js";
import { pendingQuestionsRouter } from "../routes/pending-questions.js";
import { ttsRouter } from "../routes/tts.js";
import { settingsRouter } from "../routes/settings.js";
import { localHarnessBridgeRouter, localHarnessRouter } from "../routes/local-harness.js";
import { runsRouter } from "../routes/runs.js";
import { metricsRouter } from "../routes/metrics.js";
import { metricsToolsRouter } from "../routes/metrics-tools.js";
import { usageRouter, usageInternalRouter } from "../routes/usage.js";
import { memoryRouter } from "../routes/memory.js";
import { agentIndexRouter } from "../routes/agent-index.js";
import { toolIndexRouter } from "../routes/tool-index.js";
import { digitalTwinRouter } from "../routes/digital-twin.js";
import { controlCenterRouter } from "../routes/control-center.js";
import { evalsRouter } from "../routes/evals/index.js";
import { searchEvalsRouter } from "../routes/search-evals/index.js";
import { entityExtractionRouter } from "../routes/entity-extraction.js";
import { cliAuthRouter } from "../routes/cli-auth.js";
import { slackRouter } from "../surfaces/slack/routes/index.js";
import { mcpGatewayRouter } from "../mcpgateway/index.js";
import { requireAuth, requireNoAccessToken, allowReadAccessToken, allowScopedAccessToken, requireStrictS2S, requireInternalS2S, requireUserAuth, optionalAuth, s2sKeyMatches } from "../middleware/require-auth.js";
import { requireClawAdmin, requireSearchEvalAccess } from "../middleware/agent-acl.js";
import { apiLimiter, sampleClientIp, isUnlimitedInternalS2S } from "../middleware/rate-limiters.js";

const SIGNED_INGRESS_PREFIXES = ["/webhook"] as const;

const BASE = "/claw/api/v1";

function mountRequestContext(app: Express): void {
  // Per-request structured log context (requestId) + request start/end.
  app.use(trackHttpHandler(requestLogger));
  // Identity-header firewall (defense-in-depth). A browser/client request must
  // never assert its own identity: only an internal caller holding a valid S2S
  // key may pin `x-user-id`. For everyone else we strip inbound `x-user-id` here,
  // before any route or auth middleware runs, so a forged header can't reach a
  // handler even if some route forgets to re-derive identity. The auth middlewares
  // (requireAuth/requireUserAuth) set `x-user-id` from the verified Spaces session
  // downstream. NOTE: the public ingress should ALSO strip x-user-id/x-s2s-key on
  // inbound external traffic — this is the in-process backstop, not a replacement.
  // x-s2s-key is intentionally NOT stripped: internal callers need it and it is
  // already validated in constant time (see require-auth.ts).
  app.use(trackHttpHandler((req, _res, next) => {
    if (!s2sKeyMatches(req.headers["x-s2s-key"])) {
      delete req.headers["x-user-id"];
    }
    // Phase-2: `x-org-id` / `x-user-role` are ALWAYS server-derived (set by
    // attachOrgContext from the verified session) and are never a legitimate
    // inbound header — not even over S2S (verified: xyne-claw sends neither).
    // Strip them unconditionally here so org context is fail-closed uniformly,
    // including on requireStrictS2S / unauthenticated mounts. The per-auth-
    // middleware strips remain as defense-in-depth.
    delete req.headers["x-org-id"];
    delete req.headers["x-user-role"];
    next();
  }));

  app.get("/claw/health", trackHttpHandler((_req: Request, res: Response) => {
    res.json({ status: "ok", service: "xyne-claw-auth", uptime: process.uptime() });
  }));

  app.use(BASE, trackHttpHandler((req: Request, res: Response, next: NextFunction) => {
    if (SIGNED_INGRESS_PREFIXES.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`))) {
      next();
      return;
    }
    sampleClientIp(req);
    if (isUnlimitedInternalS2S(req)) {
      next();
      return;
    }
    apiLimiter(req, res, next);
  }));
}

function mountCoreApi(app: Express): void {
  // Public bearer-link viewer. The secret arrives in x-design-share-token, not
  // the URL, so request/access logs never capture it. Every route verifies the
  // token hash and serves HTML under a CSP sandbox.
  // optionalAuth resolves the Spaces session cookie when one is present and
  // stamps x-user-id/x-org-id, but never rejects: `design` shares stay anonymous
  // while `review_room` shares additionally require org membership in-router.
  app.use(`${BASE}/public/design-shares`, trackHttpHandler(optionalAuth), trackHttpHandler(publicDesignSharesRouter));

  // MCP connector CRUD. requireUserAuth verifies a real Spaces session cookie and
  // sets x-user-id from it — so a client-supplied x-user-id header is ignored and
  // can't be forged. Was previously fully unauthenticated: anyone could POST a
  // stdio connector whose launch command the gateway then spawned (RCE).
  app.use(`${BASE}/servers`, trackHttpHandler(requireUserAuth), trackHttpHandler(serversRouter));
  app.use(`${BASE}/surface`, trackHttpHandler(requireUserAuth), trackHttpHandler(pagePanelRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(usersRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(connectionsRouter));
  // NOT behind requireAuth (so requireNoAccessToken never runs here): every
  // sub-path self-authenticates inside the router with requireStrictS2S +
  // requireSessionToken (routes/mcp.ts) — the run's HMAC session token is the
  // credential, not a user identity. Do NOT add requireAuth here expecting the
  // access-token barrier to apply; add the guard inside the router instead.
  app.use(`${BASE}/sessions`, trackHttpHandler(mcpRouter));
  app.use(`${BASE}/sessions`, trackHttpHandler(sdlcRuntimeCredentialsRouter));
  app.use(`${BASE}/gateways`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(requireClawAdmin), trackHttpHandler(gatewaysRouter));
  // allowReadAccessToken (NOT the hard barrier): device-flow CLI tokens are
  // minted with agents:read (routes/cli-auth.ts) so the CLI can list agents.
  // Reads (GET/HEAD) pass with that scope; token writes are still rejected.
  app.use(`${BASE}/agents`, trackHttpHandler(requireAuth), allowScopedAccessToken({ read: "agents:read", write: "agents:write" }), trackHttpHandler(agentsRouter));
  // NOT behind requireAuth (so requireNoAccessToken never runs here): the device
  // -flow endpoints must be reachable pre-authentication, and each route carries
  // its own guard (requireCliTokensEnabled / requireApproveAuth — routes/cli-auth.ts).
  // This is also where CLI tokens are MINTED, so it must never require one.
  app.use(`${BASE}/cli`, trackHttpHandler(cliAuthRouter));
  // Public Slack ingress; authenticates itself with the per-install HMAC secret.
  app.use(`${BASE}/surfaces/slack`, trackHttpHandler(slackRouter));
  // Messaging channels (WhatsApp, Telegram, …): admin API is user-authed inside
  // the router; the per-account webhook ingress self-authenticates per plugin.
  app.use(`${BASE}/surfaces/:channel`, trackHttpHandler(messagingRouter));
  app.use(`${BASE}/chain-workflows`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(chainWorkflowsRouter));
  app.use(`${BASE}/spaces`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(spacesRouter));
  app.use(`${BASE}/tools`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(toolsRouter));
  app.use(`${BASE}/skills`, trackHttpHandler(requireAuth), allowScopedAccessToken({ write: "skills:write" }), trackHttpHandler(skillsRouter));
  // Session-authed UI surface over the MCP Gateway registry (secret x-s2s-key
  // stays server-side; see routes/gateway-registry-ui.ts). Distinct from the
  // s2s `${BASE}/gateway` router below, which external services still call.
  app.use(`${BASE}/gateway-registry`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(gatewayRegistryUiRouter));
  app.use(`${BASE}/knowledge-base`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(knowledgeBaseRouter));
  app.use(`${BASE}/subagents`, trackHttpHandler(requireAuth), allowScopedAccessToken({ write: "subagents:write" }), trackHttpHandler(subagentsRouter));
  app.use(`${BASE}/loop-commands`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(loopCommandsRouter));
  app.use(`${BASE}/sandbox-access`, trackHttpHandler(requireUserAuth), trackHttpHandler(sandboxAccessRouter)); // sandbox-router → may this Spaces session open /claw-preview|code|term/<sandboxId>?
  app.use(`${BASE}/sandbox`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(sandboxRouter));
  app.use(`${BASE}/organizations`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(organizationsRouter));
  app.use(`${BASE}/admin/digital-twin`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(requireClawAdmin), trackHttpHandler(adminDigitalTwinRouter));
  app.use(`${BASE}/admin/sandbox-repos`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(requireClawAdmin), trackHttpHandler(adminSandboxReposRouter));
  app.use(`${BASE}/admin`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(adminRouter));
  extension?.mount(app, { base: BASE, requireAuth, requireNoAccessToken });
  // TEMPORARY — delete this mount + the import above + the file after backfill.
  app.use(`${BASE}/admin`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(adminBackfillSigningSecretsRouter));
  app.use(`${BASE}/admin`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(adminBackfillDesignSystemsRouter));
  app.use(`${BASE}/dashboard`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(dashboardRouter));
  app.use(`${BASE}/agent-chat`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(agentChatRouter));
  app.use(`${BASE}/agent-warm`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(agentWarmRouter));
  app.use(`${BASE}/artifact-apps`, trackHttpHandler(requireAuth), trackHttpHandler(artifactAppsRouter));
  app.use(`${BASE}/design-systems`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(designSystemsRouter));
  app.use(`${BASE}/artifact-app-agents`, trackHttpHandler(requireAuth), trackHttpHandler(artifactAppAgentsRouter));
  // Disabled (Storage SDK): POST /artifact-app-storage/query, /put and /delete
  // // storageBearerAuthBridge runs first: bare-Bearer SDK calls get the token's
  // // own workspaceId claim turned into the cookie form requireAuth expects.
  // // Scoped to this path only — requireAuth itself is untouched.
  // app.use(`${BASE}/artifact-app-storage`, storageBearerAuthBridge, requireAuth, artifactAppStorageRouter);
  app.use(`${BASE}/design-shares`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(designSharesRouter));
  app.use(`${BASE}/conversation-artifacts`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(conversationArtifactsRouter));
  app.use(`${BASE}/daily-brief`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(dailyBriefRouter));
  app.use(`${BASE}/proactive-inbox`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(proactiveInboxRouter));
  app.use(`${BASE}/public/gmail-push`, trackHttpHandler(gmailPushRouter));
  app.use(`${BASE}/internal/agent-chat`, trackHttpHandler(requireStrictS2S), trackHttpHandler(agentChatInternalRouter)); // progress/callback from xyne-claw
  app.use(`${BASE}/internal/agent-warm`, trackHttpHandler(requireStrictS2S), trackHttpHandler(agentWarmInternalRouter));
  app.use(`${BASE}/internal/twin-draft`, trackHttpHandler(requireInternalS2S), trackHttpHandler(twinDraftInternalRouter));  // Spaces → approve/decline an in-thread Twin reply draft (INTERNAL_S2S_KEY)
  app.use(`${BASE}/internal/attachments`, trackHttpHandler(requireInternalS2S), trackHttpHandler(attachmentsInternalRouter)); // Spaces → extract document text via claw's converters (INTERNAL_S2S_KEY)
  app.use(`${BASE}/internal/workflow-sandbox`, trackHttpHandler(requireInternalS2S), trackHttpHandler(workflowSandboxInternalRouter)); // Spaces → run workflow code in a fresh Kata sandbox via claw (INTERNAL_S2S_KEY)
  app.use(`${BASE}/internal/agents`, trackHttpHandler(requireInternalS2S), trackHttpHandler(agentsInternalRouter)); // Spaces → is this app a Claw agent? decides AGENT vs APP at install (INTERNAL_S2S_KEY)
  app.use(`${BASE}/internal/app-connectors`, trackHttpHandler(requireInternalS2S), trackHttpHandler(appConnectorsInternalRouter)); // Spaces → sdk.connectors: run the viewer's own MCP connection for an artifact app (INTERNAL_S2S_KEY)
  app.use(`${BASE}/internal/surface`, trackHttpHandler(requireStrictS2S), trackHttpHandler(surfaceInternalRouter));       // app-control calls from xyne-claw → the user's desktop window
  app.use(`${BASE}/internal/sessions`, trackHttpHandler(requireStrictS2S), trackHttpHandler(sessionsArchiveRouter));     // archive/restore session JSONLs to GCS — S2S only (transcripts)
  // Spaces → org/workspace/user provisioning. The Spaces provisioning worker
  // authenticates with the shared XYNE_CLAW_S2S_KEY (x-s2s-key) and drives the
  // org/workspace/user upserts — see services/clawSpacesSyncClient.ts in Spaces.
  app.use(`${BASE}/internal/spaces-sync`, trackHttpHandler(requireStrictS2S), trackHttpHandler(spacesSyncRouter));
  app.use(`${BASE}/internal/experiments`, trackHttpHandler(requireStrictS2S), trackHttpHandler(experimentsInternalRouter));
  app.use(`${BASE}/error-pipeline`, trackHttpHandler(errorPipelineIngestRouter)); // Grafana webhook ingest (JWT-authed inside)
  app.use(`${BASE}/internal/error-pipeline`, trackHttpHandler(requireStrictS2S), trackHttpHandler(errorPipelineInternalRouter)); // run-result callback from xyne-claw (S2S only)
  app.use(`${BASE}/internal/tts`, trackHttpHandler(requireStrictS2S), trackHttpHandler(ttsRouter));
  app.use(`${BASE}/internal/sandbox-repos`, trackHttpHandler(requireStrictS2S), trackHttpHandler(sandboxReposInternalRouter));
  app.use(`${BASE}/internal/sandbox-profiles`, trackHttpHandler(requireInternalS2S), trackHttpHandler(sandboxProfilesInternalRouter)); // Spaces → sandbox profile editor
  app.use(`${BASE}/internal/connectors`, trackHttpHandler(requireStrictS2S), trackHttpHandler(connectorsInternalRouter)); // connector availability lookup for xyne-claw (S2S only)
  app.use(`${BASE}/internal/providers`, trackHttpHandler(requireStrictS2S), trackHttpHandler(providersInternalRouter)); // AI provider availability lookup for xyne-claw (S2S only)
  app.use(`${BASE}/internal/llm-usage`, trackHttpHandler(requireStrictS2S), trackHttpHandler(usageInternalRouter));
  app.use(`${BASE}/internal/agent-create`, trackHttpHandler(requireStrictS2S), trackHttpHandler(agentCreateCheckRouter));
}

function mountOAuthProviders(app: Express): void {
  // Generic live OAuth-token read for every connector — GET /users/:userId/oauth/:provider/token.
  // Mounted before the per-provider routers (which now only serve authorize/callback)
  // so it owns the `/token` path. Same requireAuth guard; the handler additionally
  // requires the run's HMAC session token. See routes/oauth-token.ts.
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(oauthTokenRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(googleOAuthRouter));
  app.use(BASE, trackHttpHandler(googleCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(microsoftOAuthRouter));
  app.use(BASE, trackHttpHandler(microsoftCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(calendlyOAuthRouter));
  app.use(BASE, trackHttpHandler(calendlyCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(jotformOAuthRouter));
  app.use(BASE, trackHttpHandler(jotformCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(docusignOAuthRouter));
  app.use(BASE, trackHttpHandler(docusignCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(egnyteOAuthRouter));
  app.use(BASE, trackHttpHandler(egnyteCallbackRouter));
  // requireAuth on every `/users/...` OAuth initiation router so an
  // unauthenticated request can't enumerate userIds and either start an
  // OAuth flow on someone else's behalf or hit the `/:userId/oauth/*/token`
  // endpoint to exfiltrate a stored access token. Matches the docusign /
  // egnyte / calendly / jotform pattern above. The corresponding `/callback`
  // routers stay unauthenticated because the OAuth provider hits them
  // directly with no session cookie — they self-protect by verifying the
  // `state` parameter against the in-flight session.
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(miroOAuthRouter));
  app.use(BASE, trackHttpHandler(miroCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(webflowOAuthRouter));
  app.use(BASE, trackHttpHandler(webflowCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(clickupOAuthRouter));
  app.use(BASE, trackHttpHandler(clickupCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(wixOAuthRouter));
  app.use(BASE, trackHttpHandler(wixCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(attioOAuthRouter));
  app.use(BASE, trackHttpHandler(attioCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(mailerliteOAuthRouter));
  app.use(BASE, trackHttpHandler(mailerliteCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(honeycombOAuthRouter));
  app.use(BASE, trackHttpHandler(honeycombCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(customerioOAuthRouter));
  app.use(BASE, trackHttpHandler(customerioCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(notionRemoteOAuthRouter));
  app.use(BASE, trackHttpHandler(notionRemoteCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(sentryRemoteOAuthRouter));
  app.use(BASE, trackHttpHandler(sentryRemoteCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(mixpanelRemoteOAuthRouter));
  app.use(BASE, trackHttpHandler(mixpanelRemoteCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(firefliesRemoteOAuthRouter));
  app.use(BASE, trackHttpHandler(firefliesRemoteCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(atlassianRemoteOAuthRouter));
  app.use(BASE, trackHttpHandler(atlassianRemoteCallbackRouter));
  app.use(`${BASE}/users`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(rapidApiLinkedInRouter));
}

function mountRunAndWebhooks(app: Express): void {
  // DELIBERATE requireNoAccessToken exception: /run is the ONE route that
  // understands CLI/service-token scopes and enforces them itself (agent
  // allowlist + elevated-delivery scope — see routes/run.ts, `accessToken` in
  // res.locals). Every other requireAuth mount carries the barrier. Do not "fix"
  // this asymmetry by adding the barrier — it would break every service token.
  app.use(`${BASE}/internal`, trackHttpHandler(requireStrictS2S), trackHttpHandler(runRouter));
  // IMPORTANT: more-specific runStreamRouter MUST be mounted BEFORE the broader
  // runRouter at BASE. runRouter has `POST /run/:sessionId/cancel`, which would
  // otherwise match `POST /claw/api/v1/run/stream/cancel` with sessionId="stream"
  // and shadow the dedicated cancel handler in run-stream.ts. Mounting the
  // longer prefix first lets Express dispatch the right router.
  app.use(`${BASE}/run/stream`, trackHttpHandler(runStreamRouter));
  app.use(`${BASE}/internal/run-stream`, trackHttpHandler(requireStrictS2S), trackHttpHandler(runStreamInternalRouter));
  app.use(BASE, trackHttpHandler(runRouter));
  // Awakening: the result callback self-protects with requireStrictS2S and the
  // status route carries its own admin gate, so no mount-level auth here.
  app.use(BASE, trackHttpHandler(awakeningRouter));
  app.use(BASE, trackHttpHandler(agentProactivityRouter));
  // No mount-level auth on /webhook by design: it mixes auth schemes per route.
  // POST / , /result and /progress are S2S callbacks; POST /:agentSlug is hit
  // directly by Spaces and self-protects via verifySpacesSignature (per-agent
  // HMAC over the raw body). Any new route added to webhookRouter MUST carry
  // its own auth middleware explicitly.
  app.use(`${BASE}/webhook`, trackHttpHandler(webhookRouter));
  // Flow UI action webhook. Reached only via the signature-verified webhook
  // /:agentSlug proxy. requireStrictS2S keeps it unreachable by external/browser
  // callers, and the route itself re-verifies the forwarded Spaces signature
  // (see flow-action.ts) so the body-supplied userId is bound to a payload
  // Spaces signed — an S2S key alone is no longer enough to forge identity.
  app.use(`${BASE}/flow`, trackHttpHandler(requireStrictS2S), trackHttpHandler(flowActionRouter));
  app.use(`${BASE}/scheduled-jobs`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(scheduledJobsRouter));
  // Strict S2S: the ask-question tool stores questions here with the S2S key;
  // flow-action consumes them through the module's atomic Redis helper.
  app.use(`${BASE}/pending-questions`, trackHttpHandler(requireStrictS2S), trackHttpHandler(pendingQuestionsRouter));
}

function mountWorkspace(app: Express): void {
  app.use(`${BASE}/settings`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(settingsRouter));
  // Local harness: device management is user-authed; the bridge router is
  // device-token authed inside (requireDevice) and rate-limited per device.
  app.use(`${BASE}/local-harness`, trackHttpHandler(requireUserAuth), trackHttpHandler(localHarnessRouter));
  app.use(`${BASE}/local-harness-bridge`, trackHttpHandler(localHarnessBridgeRouter));
  // allowReadAccessToken (NOT the hard barrier): CLI tokens carry runs:read so
  // the CLI can list/search/fetch its own runs (GET /runs/light, /runs/search,
  // /runs/:id). Reads pass with the scope; token writes are still rejected.
  app.use(`${BASE}/runs`, trackHttpHandler(requireAuth), allowReadAccessToken("runs:read"), trackHttpHandler(runsRouter));
  // One chain so unhandled requests fall through without re-authenticating.
  app.use(`${BASE}/metrics`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(metricsRouter), trackHttpHandler(metricsToolsRouter));
  app.use(`${BASE}/usage`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(usageRouter));
  // Mount-level baseline auth (defense-in-depth): every memory route also has
  // stricter per-route middleware (requireUserAuth / requireClawAdmin), but a
  // future route that forgets it must still fail closed at the mount. requireAuth
  // (not requireUserAuth) because /recall-hits is an S2S callback from xyne-claw.
  // The per-request memoization in require-auth.ts makes the second layer free.
  app.use(`${BASE}/memory`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(memoryRouter));
  app.use(`${BASE}/agent-index`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(agentIndexRouter));
  app.use(`${BASE}/tool-index`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(toolIndexRouter));
  app.use(`${BASE}/digital-twin`, trackHttpHandler(requireUserAuth), trackHttpHandler(digitalTwinRouter));
  app.use(`${BASE}/control-center`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(controlCenterRouter));
  app.use(`${BASE}/research-agent`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(researchAgentRouter));
  app.use(`${BASE}/evals`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(requireClawAdmin), trackHttpHandler(evalsRouter));
  app.use(`${BASE}/search-evals`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(requireSearchEvalAccess), trackHttpHandler(searchEvalsRouter));
  // A run reads a whole channel with no per-user ACL guard — operator action only.
  app.use(`${BASE}/entity-extraction`, trackHttpHandler(requireAuth), trackHttpHandler(requireNoAccessToken), trackHttpHandler(requireClawAdmin), trackHttpHandler(entityExtractionRouter));
}

function mountGatewayAndErrors(app: Express): void {
  // MCP Gateway routes (for backend service registration)
  // NOT behind requireAuth (so requireNoAccessToken never runs here): gateway
  // routes authenticate per-route with gatewayTenantAuth + gatewayRegistrationAuth
  // (mcpgateway/middleware/gateway-auth.ts) against the registration API key.
  app.use(`${BASE}/gateway`, trackHttpHandler(mcpGatewayRouter));
  app.use(errorMiddleware);
}

export function mountRoutes(app: Express): void {
  mountRequestContext(app);
  mountCoreApi(app);
  mountOAuthProviders(app);
  mountRunAndWebhooks(app);
  mountWorkspace(app);
  mountGatewayAndErrors(app);
}
