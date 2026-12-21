import { type Express, type NextFunction, type Request, type Response } from "express";
import { scheduledJobsRouter } from "../routes/scheduled-jobs.js";
import { requestLogger } from "../middleware/requestLogger.js";
import { asyncHandler, errorMiddleware } from "../lib/http.js";
import { serversRouter } from "../routes/servers.js";
import { connectionsRouter } from "../routes/connections.js";
import { mcpRouter } from "../routes/mcp.js";
import { gitScopeRouter } from "../routes/git-scope.js";
import { runTokenRouter } from "../routes/run-token.js";
import { agentProactivityRouter } from "../routes/agent-proactivity.js";
import { internalRunRouter, runRouter } from "../routes/run.js";
import { runStreamRouter, runStreamInternalRouter } from "../routes/run-stream.js";
import { usersRouter } from "../routes/users.js";
import { spacesSyncRouter } from "../routes/spaces-sync.js";
// import { gatewaysRouter } from "../routes/gateways.js"; // disabled below: not org-scoped
import { webhookRouter } from "../routes/webhook.js";
import { agentFlowActionRouter, flowActionRouter } from "../routes/flow-action.js";
import { twinDraftInternalRouter } from "../routes/twin-draft-internal.js";
import { attachmentsInternalRouter } from "../routes/attachments.js";
import { workflowSandboxInternalRouter } from "../routes/workflow-sandbox-internal.js";
import { appConnectorsInternalRouter } from "../routes/app-connectors-internal.js";
import { mcpCredentialsInternalRouter } from "../routes/mcp-credentials-internal.js";
import { modelCredentialsInternalRouter } from "../routes/model-credentials-internal.js";
import { agentsInternalRouter } from "../routes/agents-internal.js";
import { brainCardInternalRouter } from "../routes/brain-card-internal.js";
import { agentsRouter } from "../routes/agents.js";
import { spacesRouter } from "../routes/spaces.js";
import { toolsRouter } from "../routes/tools.js";
import { researchAgentRouter } from "../routes/research-agent.js";
import { skillsInternalRouter, skillsRouter } from "../routes/skills.js";
// gateway: off until its JWT key and service URLs move behind the data plane.
// import { gatewayRegistryUiRouter } from "../routes/gateway-registry-ui.js";
import { knowledgeBaseRouter } from "../routes/knowledge-base.js";
import subagentsRouter from "../routes/subagents.js";
import loopCommandsRouter from "../routes/loop-commands.js";
import sandboxRouter from "../routes/sandbox.js";
import sandboxAccessRouter from "../routes/sandbox-access.js";
import { adminRouter } from "../routes/admin.js";
import { extension } from "./extension.js";
import { adminDigitalTwinRouter } from "../routes/admin-digital-twin.js";
// import { adminSandboxReposRouter } from "../routes/admin-sandbox-repos.js"; // disabled below: not org-scoped
import { internalXyneColleagueRouter } from "../routes/xyne-colleague-config.js";
// import { adminXyneColleagueRouter } from "../routes/xyne-colleague-config.js"; // disabled below: not org-scoped
import { sandboxReposInternalRouter } from "../routes/sandbox-repos-internal.js";
import { sandboxProfilesInternalRouter } from "../routes/sandbox-profiles-internal.js";
import { organizationsRouter } from "../routes/organizations.js";
// TEMPORARY — delete after backfill of agents.signingSecret is complete.
// TEMPORARY — delete this import + its mount + the file once XYNE-66817's
// backfill has run everywhere and `agent.config.designSystem` is dropped.
import { adminBackfillDesignSystemsRouter } from "../routes/admin-backfill-design-systems.js";
import { dashboardRouter } from "../routes/dashboard.js";
// TODO(claw-enc): move to the claw encryption service
import { canvasSdkRouter, deskCanvasCallbackRouter, spacesToolsRelayRouter } from "../routes/canvas-internal.js";
// Disabled: WhatsApp is off (see the mount below).
// import { messagingRouter } from "../surfaces/messaging/routes/index.js";
import { agentChatRouter, agentChatInternalRouter } from "../routes/agent-chat.js";
import { devicesRouter } from "../routes/devices.js";
import { approvalRetryRouter } from "../routes/approval-retry.js";
import { agentWarmRouter } from "../routes/agent-warm.js";
import { artifactAppsInternalRouter, artifactAppsRouter } from "../routes/artifact-apps.js";
import { designSystemsRouter } from "../routes/design-systems.js";
import { artifactAppAgentsRouter } from "../routes/artifact-app-agents.js";
// Disabled (Storage SDK)
// import { artifactAppStorageRouter, storageBearerAuthBridge } from "../routes/artifact-app-storage.js";
import { designSharesRouter, publicDesignSharesRouter } from "../routes/design-shares.js";
import { conversationArtifactsRouter } from "../routes/conversation-artifacts.js";
import { sessionsArchiveRouter } from "../routes/sessions-archive.js";
import { surfaceInternalRouter } from "../routes/surface-internal.js";
import { pagePanelRouter } from "../routes/page-panel.js";
import { connectorsInternalRouter } from "../routes/connectors-internal.js";
import { providersInternalRouter } from "../routes/providers-internal.js";
import { agentCreateCheckRouter } from "../routes/agent-create-check.js";
import { finishFromApp, oauthFinishRouter } from "../lib/oauth-state.js";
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
import { rapidApiLinkedInRouter } from "../routes/rapidapi-linkedin.js";
import { dailyBriefRouter } from "../routes/daily-brief.js";
// Disabled: the Gmail inbox is off (see the mounts below).
// import { proactiveInboxRouter, gmailPushRouter } from "../routes/proactive-inbox.js";
import { pendingQuestionsRouter } from "../routes/pending-questions.js";
import { ttsRouter } from "../routes/tts.js";
import { settingsRouter } from "../routes/settings.js";
import { localHarnessBridgeRouter, localHarnessRouter } from "../routes/local-harness.js";
import { runsInternalRouter, runsRouter } from "../routes/runs.js";
import { metricsRouter } from "../routes/metrics.js";
import { metricsToolsRouter } from "../routes/metrics-tools.js";
import { usageRouter, usageInternalRouter } from "../routes/usage.js";
import { memoryInternalRouter, memoryRouter } from "../routes/memory.js";
import { agentIndexRouter } from "../routes/agent-index.js";
import { toolIndexRouter } from "../routes/tool-index.js";
import { digitalTwinRouter } from "../routes/digital-twin.js";
import { controlCenterRouter } from "../routes/control-center.js";
// import { evalsRouter } from "../routes/evals/index.js"; // disabled below: not org-scoped
import { searchEvalsRouter } from "../routes/search-evals/index.js";
// import { entityExtractionRouter } from "../routes/entity-extraction.js"; // disabled below: not org-scoped
import { slackRouter } from "../surfaces/slack/routes/index.js";
// gateway: off until its JWT key and service URLs move behind the data plane.
// import { mcpGatewayRouter } from "../mcpgateway/index.js";
import { requireAgentRun, requireAuth, requireUserAuth } from "../middleware/require-auth.js";
import { requireOrgAdmin, requireSearchEvalAccess } from "../middleware/agent-acl.js";
import { apiLimiter, oauthLimiter, sampleClientIp, isUnlimitedSpacesCall } from "../middleware/rate-limiters.js";
import { requireAnyService, requireRuntime, requireSpacesService } from "../lib/service-assertion.js";

const SIGNED_INGRESS_PREFIXES = ["/webhook"] as const;

const BASE = "/claw/api/v1";

function mountRequestContext(app: Express): void {
  // Per-request structured log context (requestId) + request start/end.
  app.use(requestLogger);
  // No caller may name a user by header: identity comes only from a verified
  // Spaces session, a Spaces delegation token or a run token (each
  // auth middleware sets x-user-id from that). Strip any inbound x-user-id here,
  // before any route runs, so a forged header can't reach a handler even if a
  // route forgets to re-derive identity.
  app.use((req, _res, next) => {
    delete req.headers["x-user-id"];
    // `x-org-id` / `x-user-role` are always server-derived (attachOrgContext).
    delete req.headers["x-org-id"];
    delete req.headers["x-user-role"];
    next();
  });

  app.get("/claw/health", (_req: Request, res: Response) => {
    res.json({ status: "ok", service: "xyne-claw-auth", uptime: process.uptime() });
  });

  app.use(BASE, (req: Request, res: Response, next: NextFunction) => {
    if (SIGNED_INGRESS_PREFIXES.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`))) {
      next();
      return;
    }
    sampleClientIp(req);
    if (isUnlimitedSpacesCall(req)) {
      next();
      return;
    }
    apiLimiter(req, res, next);
  });
}

function mountCoreApi(app: Express): void {
  // Public bearer-link viewer. The secret arrives in x-design-share-token, not
  // the URL, so request/access logs never capture it. Every route verifies the
  // token hash and serves HTML under a CSP sandbox.
  // The link alone is not enough: the viewer must be signed in to Spaces, and
  // `review_room` shares additionally require org membership in-router.
  app.use(`${BASE}/public/design-shares`, requireUserAuth, publicDesignSharesRouter);

  // MCP connector CRUD. requireUserAuth verifies a real Spaces session cookie and
  // sets x-user-id from it — so a client-supplied x-user-id header is ignored and
  // can't be forged. Was previously fully unauthenticated: anyone could POST a
  // stdio connector whose launch command the gateway then spawned (RCE).
  app.use(`${BASE}/servers`, requireUserAuth, serversRouter);
  app.use(`${BASE}/surface`, requireUserAuth, pagePanelRouter);
  app.use(`${BASE}/users`, requireAuth, usersRouter);
  app.use(`${BASE}/users`, requireAuth, connectionsRouter);
  // NOT behind requireAuth: every sub-path self-authenticates inside the router with a
  // runtime service assertion + requireSessionToken (routes/mcp.ts) — the run's HMAC
  // session token is the credential, not a user identity. Add guards inside the router.
  app.use(`${BASE}/sessions`, mcpRouter);
  app.use(`${BASE}/sessions`, gitScopeRouter); // sandbox git scope signer: runtime proof + session token, inside the router
  app.use(`${BASE}/sessions`, runTokenRouter); // a queued run's token, refreshed: runtime proof + the run's token, inside the router
  // Disabled: not org-scoped (one gateway registry, no org column, shared by every org). Re-enable per org or for platform operators.
  // app.use(`${BASE}/gateways`, requireAuth, requireOrgAdmin, gatewaysRouter);
  app.use(`${BASE}/agents`, requireAuth, agentsRouter);
  // Public Slack ingress; authenticates itself with the per-install HMAC secret.
  app.use(`${BASE}/surfaces/slack`, slackRouter);
  // Messaging channels (WhatsApp, Telegram, …): admin API is user-authed inside
  // the router; the per-account webhook ingress self-authenticates per plugin.
  // Disabled: WhatsApp is off until approvals and number links are proven at the data plane.
  // app.use(`${BASE}/surfaces/:channel`, messagingRouter);
  // Off: Spaces thread mentions only (2026-11-12).
  // app.use(`${BASE}/chain-workflows`, requireAuth, chainWorkflowsRouter);
  app.use(`${BASE}/spaces`, requireAuth, spacesRouter);
  app.use(`${BASE}/tools`, requireAuth, toolsRouter);
  app.use(`${BASE}/skills`, requireAuth, skillsRouter);
  // Session-authed UI surface over the MCP Gateway registry (the gateway's own
  // registration key stays server-side; see routes/gateway-registry-ui.ts). Distinct
  // from the `${BASE}/gateway` router below, which external services call.
  // gateway: off until its JWT key and service URLs move behind the data plane.
  // app.use(`${BASE}/gateway-registry`, requireAuth, gatewayRegistryUiRouter);
  app.use(`${BASE}/knowledge-base`, requireAuth, knowledgeBaseRouter);
  app.use(`${BASE}/subagents`, requireAuth, subagentsRouter);
  app.use(`${BASE}/loop-commands`, requireAuth, loopCommandsRouter);
  app.use(`${BASE}/sandbox-access`, requireUserAuth, sandboxAccessRouter); // sandbox-router → may this Spaces session open /claw-preview|code|term/<sandboxId>?
  app.use(`${BASE}/sandbox`, requireAuth, sandboxRouter);
  app.use(`${BASE}/organizations`, requireAuth, organizationsRouter);
  app.use(`${BASE}/admin/digital-twin`, requireAuth, requireOrgAdmin, adminDigitalTwinRouter);
  // Disabled: not org-scoped (sandbox repo configs keyed globally by key, shared by every org). Re-enable per org or for platform operators.
  // app.use(`${BASE}/admin/sandbox-repos`, requireAuth, requireOrgAdmin, adminSandboxReposRouter);
  // Disabled: not org-scoped (one Xyne Colleague prompt config, shared by every org). Re-enable per org or for platform operators.
  // app.use(`${BASE}/admin/xyne-colleague`, requireAuth, requireOrgAdmin, adminXyneColleagueRouter);
  app.use(`${BASE}/admin`, requireAuth, adminRouter);
  extension?.mount(app, { base: BASE, requireAuth });
  app.use(`${BASE}/admin`, requireAuth, adminBackfillDesignSystemsRouter);
  app.use(`${BASE}/dashboard`, requireAuth, dashboardRouter);
  app.use(`${BASE}/agent-chat`, requireAuth, agentChatRouter);
  app.use(`${BASE}/devices`, requireAuth, devicesRouter);
  app.use(`${BASE}/approval-retry`, requireAuth, approvalRetryRouter);
  app.use(`${BASE}/agent-warm`, requireAuth, agentWarmRouter);
  app.use(`${BASE}/artifact-apps`, requireAuth, artifactAppsRouter);
  app.use(`${BASE}/design-systems`, requireAuth, designSystemsRouter);
  app.use(`${BASE}/artifact-app-agents`, requireAuth, artifactAppAgentsRouter);
  // Disabled (Storage SDK): POST /artifact-app-storage/query, /put and /delete
  // // storageBearerAuthBridge runs first: bare-Bearer SDK calls get the token's
  // // own workspaceId claim turned into the cookie form requireAuth expects.
  // // Scoped to this path only — requireAuth itself is untouched.
  // app.use(`${BASE}/artifact-app-storage`, storageBearerAuthBridge, requireAuth, artifactAppStorageRouter);
  app.use(`${BASE}/design-shares`, requireAuth, designSharesRouter);
  app.use(`${BASE}/conversation-artifacts`, requireAuth, conversationArtifactsRouter);
  app.use(`${BASE}/daily-brief`, requireAuth, dailyBriefRouter);
  // Disabled: the Gmail inbox is off (its nudges went out over WhatsApp, which is off too).
  // app.use(`${BASE}/proactive-inbox`, requireAuth, proactiveInboxRouter);
  // app.use(`${BASE}/public/gmail-push`, gmailPushRouter);
  app.use(`${BASE}/internal/agent-chat`, requireRuntime, agentChatInternalRouter); // progress/callback from xyne-claw
  app.use(`${BASE}/internal/twin-draft`, requireSpacesService, twinDraftInternalRouter);  // Spaces → approve/decline an in-thread Twin reply draft (Spaces service assertion)
  app.use(`${BASE}/internal/attachments`, requireAnyService, attachmentsInternalRouter); // Spaces → extract document text via claw's converters (Spaces service assertion)
  app.use(`${BASE}/internal/workflow-sandbox`, requireSpacesService, workflowSandboxInternalRouter); // Spaces → run workflow code in a fresh Kata sandbox via claw (Spaces service assertion)
  app.use(`${BASE}/internal/agents`, requireSpacesService, agentsInternalRouter); // Spaces → is this app a Claw agent? decides AGENT vs APP at install (Spaces service assertion)
  app.use(`${BASE}/internal/xyne-colleague`, requireSpacesService, internalXyneColleagueRouter); // Spaces → the Xyne Colleague worker's prompts at call start (Spaces service assertion)
  app.use(`${BASE}/internal/brain-card`, requireSpacesService, brainCardInternalRouter); // Spaces → post or update a person's brain card in their DM with the Brain agent (Spaces service assertion)
  app.use(`${BASE}/internal/app-connectors`, requireSpacesService, appConnectorsInternalRouter); // Spaces → sdk.connectors: run the viewer's own MCP connection for an artifact app (Spaces service assertion)
  app.use(`${BASE}/internal/model-credentials`, modelCredentialsInternalRouter); // data plane → store a model credential it re-sealed after an OAuth refresh (data plane service assertion, in the router)
  app.use(`${BASE}/internal/mcp-credentials`, mcpCredentialsInternalRouter); // data plane → store a connection it re-sealed after an OAuth refresh (data plane service assertion, in the router)
  app.use(`${BASE}/internal/surface`, requireAgentRun, surfaceInternalRouter);      // app-control calls from a run → its user's desktop window (the run's token)
  app.use(`${BASE}/internal/sessions`, requireRuntime, sessionsArchiveRouter);     // archive/restore session JSONLs to GCS — runtime only (transcripts)
  // Spaces → org/workspace/user provisioning. The Spaces provisioning worker
  // authenticates with a Spaces service assertion and drives the
  // org/workspace/user upserts — see services/clawSpacesSyncClient.ts in Spaces.
  app.use(`${BASE}/internal/spaces-sync`, requireSpacesService, spacesSyncRouter);
  // Off: Spaces thread mentions only (2026-11-12).
  // app.use(`${BASE}/internal/experiments`, requireRuntime, experimentsInternalRouter);
  app.use(`${BASE}/internal/tts`, requireAnyService, ttsRouter);
  app.use(`${BASE}/internal/sandbox-repos`, requireRuntime, sandboxReposInternalRouter);
  app.use(`${BASE}/internal/sandbox-profiles`, requireSpacesService, sandboxProfilesInternalRouter); // Spaces → sandbox profile editor
  app.use(`${BASE}/internal/connectors`, requireAgentRun, connectorsInternalRouter); // connector availability for a run's user and agent (the run's token)
  app.use(`${BASE}/internal/providers`, requireAgentRun, providersInternalRouter); // AI provider availability for a run's user (the run's token)
  app.use(`${BASE}/internal/llm-usage`, requireRuntime, usageInternalRouter); // claw runtime's LLM usage reports (runtime only)
  app.use(`${BASE}/internal/agent-create`, requireRuntime, agentCreateCheckRouter);
  // A running agent acting for its user: every route here is guarded by
  // requireAgentRun (runtime assertion + the run's token). Mounted before the
  // catch-all `${BASE}/internal` run router (mountRunAndWebhooks).
  app.use(`${BASE}/internal/memory`, memoryInternalRouter);
  app.use(`${BASE}/internal/skills`, skillsInternalRouter);
  app.use(`${BASE}/internal/artifact-apps`, artifactAppsInternalRouter);
  app.use(`${BASE}/internal/runs`, runsInternalRouter);
  // The MCP service's host relay for the Spaces tools (each route checks the call's host token);
  // desk result from xyne-claw; SDK markdown routes for keyed canvases.
  app.use(`${BASE}/internal/spaces-tools`, spacesToolsRelayRouter);
  app.use(`${BASE}/internal/desk-canvas`, requireRuntime, deskCanvasCallbackRouter);
  app.use(`${BASE}/canvases`, requireUserAuth, canvasSdkRouter);
}

function mountOAuthProviders(app: Express): void {
  // The per-provider routers serve authorize/callback only: no route hands a stored token out.
  // Every provider's callback ends here, for the signed-in person who started it.
  app.use(BASE, oauthFinishRouter);
  // The desktop app finishing a sign-in its system browser handed back.
  app.post(`${BASE}/oauth/finish/:id`, oauthLimiter, requireAuth, asyncHandler(finishFromApp));
  app.use(`${BASE}/users`, requireAuth, googleOAuthRouter);
  app.use(BASE, googleCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, microsoftOAuthRouter);
  app.use(BASE, microsoftCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, calendlyOAuthRouter);
  app.use(BASE, calendlyCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, jotformOAuthRouter);
  app.use(BASE, jotformCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, docusignOAuthRouter);
  app.use(BASE, docusignCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, egnyteOAuthRouter);
  app.use(BASE, egnyteCallbackRouter);
  // requireAuth on every `/users/...` OAuth initiation router so an
  // unauthenticated request can't enumerate userIds and either start an
  // OAuth flow on someone else's behalf or hit the `/:userId/oauth/*/token`
  // endpoint to exfiltrate a stored access token. Matches the docusign /
  // egnyte / calendly / jotform pattern above. The corresponding `/callback`
  // routers stay unauthenticated: the browser arrives from the provider's site,
  // so Spaces' SameSite=Strict cookie isn't sent. They only park the code;
  // /oauth/finish stores it for the signed-in user (lib/oauth-state.ts).
  app.use(`${BASE}/users`, requireAuth, miroOAuthRouter);
  app.use(BASE, miroCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, webflowOAuthRouter);
  app.use(BASE, webflowCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, clickupOAuthRouter);
  app.use(BASE, clickupCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, wixOAuthRouter);
  app.use(BASE, wixCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, attioOAuthRouter);
  app.use(BASE, attioCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, mailerliteOAuthRouter);
  app.use(BASE, mailerliteCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, honeycombOAuthRouter);
  app.use(BASE, honeycombCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, customerioOAuthRouter);
  app.use(BASE, customerioCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, notionRemoteOAuthRouter);
  app.use(BASE, notionRemoteCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, sentryRemoteOAuthRouter);
  app.use(BASE, sentryRemoteCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, mixpanelRemoteOAuthRouter);
  app.use(BASE, mixpanelRemoteCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, firefliesRemoteOAuthRouter);
  app.use(BASE, firefliesRemoteCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, atlassianRemoteOAuthRouter);
  app.use(BASE, atlassianRemoteCallbackRouter);
  app.use(`${BASE}/users`, requireAuth, rapidApiLinkedInRouter);
}

function mountRunAndWebhooks(app: Express): void {
  app.use(`${BASE}/internal`, requireAnyService, internalRunRouter);
  app.use(`${BASE}/run/stream`, runStreamRouter);
  app.use(`${BASE}/internal/run-stream`, requireRuntime, runStreamInternalRouter);
  app.use(BASE, runRouter);
  // Awakening: the result callback self-protects with requireRuntime and the
  // status route carries its own admin gate, so no mount-level auth here.
  // Off: Spaces thread mentions only (2026-11-12).
  // app.use(BASE, awakeningRouter);
  app.use(BASE, agentProactivityRouter);
  // No mount-level auth on /webhook by design: it mixes auth schemes per route.
  // /result and /progress are runtime callbacks (service assertion + run token);
  // /pr-event comes from Spaces; POST /app/:appId is hit directly by
  // Spaces and self-protects with its signed event token. Any new route added to
  // webhookRouter MUST carry its own auth middleware explicitly.
  app.use(`${BASE}/webhook`, webhookRouter);
  // Flow UI action webhook. Reached only through claw-auth's own signed proxy hop;
  // requireRuntime keeps it unreachable by external/browser callers, and the
  // route re-verifies the forwarded Spaces signature (see flow-action.ts) so the
  // body-supplied userId is bound to a payload Spaces signed.
  // Clicks on cards a Claw agent posted: Spaces calls this directly with a
  // signed, single-use event token (flow-action.ts verifyAgentFlowClick).
  // Must stay above the service-gated /flow mount.
  app.use(`${BASE}/flow/app`, agentFlowActionRouter);
  app.use(`${BASE}/flow`, requireRuntime, flowActionRouter);
  // Each job runs under a delegation its owner signs in the Claw UI (the data plane checks it).
  app.use(`${BASE}/scheduled-jobs`, requireAuth, scheduledJobsRouter);
  // Runtime only: the ask-question tool stores questions here (service assertion);
  // flow-action consumes them through the module's atomic Redis helper.
  app.use(`${BASE}/pending-questions`, requireRuntime, pendingQuestionsRouter);
}

function mountWorkspace(app: Express): void {
  app.use(`${BASE}/settings`, requireAuth, settingsRouter);
  // Local harness: device management is user-authed; the bridge router is
  // device-token authed inside (requireDevice) and rate-limited per device.
  app.use(`${BASE}/local-harness`, requireUserAuth, localHarnessRouter);
  app.use(`${BASE}/local-harness-bridge`, localHarnessBridgeRouter);
  app.use(`${BASE}/runs`, requireAuth, runsRouter);
  // One chain so unhandled requests fall through without re-authenticating.
  app.use(`${BASE}/metrics`, requireAuth, metricsRouter, metricsToolsRouter);
  app.use(`${BASE}/usage`, requireAuth, usageRouter);
  // Mount-level baseline auth (defense-in-depth): every memory route also has
  // stricter per-route middleware (requireUserAuth / requireOrgAdmin), but a
  // future route that forgets it must still fail closed at the mount. The
  // runtime's memory calls are under /internal/memory (requireAgentRun).
  // The per-request memoization in require-auth.ts makes the second layer free.
  app.use(`${BASE}/memory`, requireAuth, memoryRouter);
  app.use(`${BASE}/agent-index`, requireAuth, agentIndexRouter);
  app.use(`${BASE}/tool-index`, requireAuth, toolIndexRouter);
  app.use(`${BASE}/digital-twin`, requireUserAuth, digitalTwinRouter);
  app.use(`${BASE}/control-center`, requireAuth, controlCenterRouter);
  app.use(`${BASE}/research-agent`, requireAuth, researchAgentRouter);
  // Disabled: not org-scoped (eval folders, conversations and judges have no org column, shared by every org). Re-enable per org or for platform operators.
  // app.use(`${BASE}/evals`, requireAuth, requireOrgAdmin, evalsRouter);
  app.use(`${BASE}/search-evals`, requireAuth, requireSearchEvalAccess, searchEvalsRouter);
  // A run reads a whole channel with no per-user ACL guard — operator action only.
  // Disabled: not org-scoped (runs and entity types keyed by a request-named Spaces workspace, not an org, shared by every org). Re-enable per org or for platform operators.
  // app.use(`${BASE}/entity-extraction`, requireAuth, requireOrgAdmin, entityExtractionRouter);
}

function mountGatewayAndErrors(app: Express): void {
  // MCP Gateway routes (for backend service registration)
  // NOT behind requireAuth: gateway
  // routes authenticate per-route with gatewayTenantAuth + gatewayRegistrationAuth
  // (mcpgateway/middleware/gateway-auth.ts) against the registration API key.
  // gateway: off until its JWT key and service URLs move behind the data plane.
  // app.use(`${BASE}/gateway`, mcpGatewayRouter);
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
