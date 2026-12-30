import {
  ApprovalRequirement,
  BaseConnector,
  ConnectorRegistry,
  ServiceRegistry,
  WorkflowExecutor,
  WorkflowRuntime,
  type AnyStep,
  type ApprovalConfig,
  type ExecutorLogger,
} from '@xyne/workflow-sdk';
import { signServiceAssertion } from '@/claw/serviceAuth';
import { HostAgentStep } from '@xyne/workflow-sdk/agents/host';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { workflowsQueue } from '@/queues/workflowsQueue';
import { workflowsCronQueue } from '@/queues/workflowsCronQueue';
import { conversationalFlowQueue } from '@/queues/conversationalFlowQueue';
import { workflowChatEvents } from '@/services/workflowChat/core/runEvents';
// DISABLED for now: @xyne/connector-sdk (GitHub, Bitbucket). Its steps send stored credentials out,
// which run-data encryption does not cover yet. Re-enable by uncommenting here and below.
// import { BitbucketConnector } from '@xyne/connector-sdk/bitbucket';
// import { GitHubConnector } from '@xyne/connector-sdk/github';
import { XyneSpacesConnector } from './connectors/xyne-spaces';
import { ReleaseConnector } from './connectors/release';
import { ClawAgentProvider } from './agents/claw-provider';
// Disabled (Claw)
// import { SdlcArtifactAgentProvider } from './agents/sdlc-artifact-provider';
// import { SDLC_AGENT_STEP_TYPE, SdlcAgentProvider } from './agents/sdlc-agent-provider';
// import { SdlcWikiPlanStep } from '@/sdlc/wiki/wikiPlanStep';
import { RedisEventBus } from './adapters/event-bus';
import { PrismaPersistenceAdapter } from './adapters/persistence';
import { BullQueueAdapter } from './adapters/queue';
// DISABLED for now: the code sandbox (CODE step, `run_code`). Code would receive encrypted run data
// as ciphertext; opening it at the sandbox boundary is not built yet. Re-enable by uncommenting here and below.
// import { createWorkflowSandboxAdapter } from './adapters/sandbox';
import { checkRunJsonSteps, runDataEncrypted, sealStepOutputs } from './encryption/storedRunJson';
import { sealedEvaluation } from './encryption/sealedEvaluation';
import { SpacesApiAdapter, prepareSealedHttpRequests } from './adapters/api';
import { prepareSealedTriggerSecrets } from './encryption/sealedCredential';
import { preparePlainInputs } from './encryption/sealedInput';
import { SealedVariableResolver } from './encryption/embeddedSealed';
import { BullSchedulerAdapter } from './adapters/scheduler';
import { workflowStorage } from './adapters/storage';
import { XyneWorkflowAuthorizer } from './authorizer';
import { DEFAULT_CRON_TIMEZONE } from './constants';
import type { XyneCtx, XyneFilter } from './types';

/** The SDK logs through the host's logger rather than owning one. */
const sdkLogger: ExecutorLogger = {
  info: (msg) => logger.info(`[workflows] ${msg}`),
  warn: (msg) => logger.warn(`[workflows] ${msg}`),
  error: (msg) => logger.error(`[workflows] ${msg}`),
};

const BASE_URL = config.workflows.baseUrl;

export const persistence = new PrismaPersistenceAdapter();
export const eventBus = new RedisEventBus(workflowChatEvents(persistence));

const storage = workflowStorage;
/** Code-execution sandbox (Kata, through xyne-claw) for the CODE step and `run_code`; undefined when not configured. */
// DISABLED for now (see the import above): with no sandbox, a CODE step fails closed.
// const sandbox = createWorkflowSandboxAdapter();
const services = new ServiceRegistry();

const connectors = new ConnectorRegistry();
/** This backend's own connectors: their steps declare which fields take sealed text (sealedInput.ts). */
const ownConnectors = [new XyneSpacesConnector(), new ReleaseConnector()];
for (const connector of ownConnectors) connectors.register(connector);
// DISABLED for now (see the imports above).
// connectors.register(new GitHubConnector());
// connectors.register(new BitbucketConnector({ apiBaseUrl: config.bitbucket.baseUrl }));

/**
 * RUN_AGENT — runs on xyne-claw. See docs/guidelines/workflows/AGENTS.md.
 *
 * Claw is where this product's agents live: their prompts, tools, MCP connections, model policy and
 * approvals are all configured there. So a workflow author picks one of the org's agents and gives
 * it a task, rather than assembling an agent inline.
 *
 * Dispatch-and-callback, not streaming — the step parks and its worker slot is released for the
 * duration of the run. Claw reports back to `/api/internal/workflows-v2/claw-callback`.
 *
 * This replaced an interim step that drove the SDK's bundled pi-mono runtime against LiteLLM. That
 * removal is what lets the backend drop the pi peer dependencies: `@xyne/workflow-sdk/agents/host`
 * is pi-free, and nothing else here imports the pi-ful `/agents` barrel.
 */
class ClawConnector extends BaseConnector {
  readonly id = 'claw';
  readonly version = '1.0.0';
  readonly name = 'Xyne Claw';
  readonly description = 'Agents configured on xyne-claw';
  readonly icon = 'bot';
  readonly credentials = [];
  readonly triggers = [];
  readonly steps: readonly AnyStep[] = [
    new HostAgentStep(new ClawAgentProvider(), {
      type: 'RUN_AGENT',
      name: 'Run Agent',
      description: "Run one of your workspace's agents and use its response",
      category: 'ai',
    }),
  ];
}

// Disabled (Claw)
// /** SDLC hub steps. The agent steps dispatch to claw's sdlc-agent, so they share its gate. */
// class SdlcConnector extends BaseConnector {
//   readonly id = 'sdlc';
//   readonly version = '1.0.0';
//   readonly name = 'SDLC';
//   readonly description = 'Steps that work on an SDLC hub';
//   readonly icon = 'git-branch';
//   readonly credentials = [];
//   readonly triggers = [];
//   readonly steps: readonly AnyStep[] = [
//     new HostAgentStep(new SdlcArtifactAgentProvider(), {
//       type: 'CREATE_SDLC_ARTIFACT',
//       name: 'Create SDLC artifact',
//       description: "Generate or refresh one document in an SDLC hub's artifact type",
//       category: 'ai',
//     }),
//     new HostAgentStep(new SdlcAgentProvider(), {
//       type: SDLC_AGENT_STEP_TYPE,
//       name: 'SDLC Agent',
//       description: 'Run the SDLC agent in a hub, optionally pinned to one repository',
//       category: 'ai',
//     }),
//     new SdlcWikiPlanStep(),
//   ];
// }

// Dispatch to claw-auth is signed with Spaces' own key (claw/serviceAuth.ts).
if (config.xyneClaw.authUrl && signServiceAssertion('xyne-claw-auth', 'POST', '/claw/api/v1/webhook')) {
  connectors.register(new ClawConnector());
  logger.info('[workflows] RUN_AGENT registered (xyne-claw, signed dispatch)');
  // Disabled (Claw)
  // connectors.register(new SdlcConnector());
  // logger.info('[workflows] CREATE_SDLC_ARTIFACT, SDLC_AGENT and SDLC_WIKI_PLAN registered');
} else {
  logger.warn('[workflows] xyne-claw not configured — RUN_AGENT will not be available');
}

// What stays plain text in a run's saved data is the manifest's workflowRun rule: the steps registered above are checked against it (storedRunJson.ts).
checkRunJsonSteps(connectors.listSteps().map(({ step }) => step));
// An HTTP step's request with sealed values: a header's text becomes one sealed value, and a sealed value in the address is refused.
prepareSealedHttpRequests(connectors.listSteps().map(({ step }) => step));
// This backend's own steps refuse sealed text in a field that takes plain values only.
preparePlainInputs(ownConnectors.flatMap((connector) => connector.steps));
prepareSealedTriggerSecrets(connectors.listTriggers().map(({ trigger }) => trigger));
// A step's output is sealed when the step finishes, as a save would seal it (storedRunJson.ts).
sealStepOutputs(connectors.listSteps().map(({ step }) => step));
if (runDataEncrypted()) logger.info("[workflows] run data is stored encrypted, by the client manifest's workflowRun rule");

/**
 * Go-live approval: a workflow using any of these steps waits for someone with WORKFLOWS ADMIN
 * (authorizer.ts) before it goes live, unless that person turns it on themselves. These are the
 * steps that reach outside the workspace (every GitHub and Bitbucket step, read or write), or
 * run arbitrary code.
 * While such a workflow is live, its edits wait in a draft version, which its author submits and
 * the same people approve; the published version runs on. Anything else its author publishes.
 */
const REVIEWED = ApprovalRequirement.REQUIRED;
const APPROVAL_POLICY = {
  default: ApprovalRequirement.NOT_REQUIRED,
  steps: {
    HTTP_REQUEST: REVIEWED,
    CODE: REVIEWED,
    RUN_AGENT: REVIEWED,
    'github.create_issue': REVIEWED,
    'github.create_comment': REVIEWED,
    'github.get_pull_request': REVIEWED,
    'github.list_commits_in_range': REVIEWED,
    'github.list_changed_files': REVIEWED,
    'bitbucket.create_pull_request_comment': REVIEWED,
    'bitbucket.get_pull_request': REVIEWED,
    'bitbucket.list_commits_in_range': REVIEWED,
    'bitbucket.list_changed_files': REVIEWED,
  },
  triggers: {},
} as const satisfies ApprovalConfig;

// Through the proxy a workflow reaches only WORKFLOW_EGRESS_ALLOWED_HOSTS; with none set the SDK
// refuses every such request ("*" lets the proxy decide). Said once here, not only in failed runs.
if (config.ssrf.egressProxyUrl && !config.ssrf.workflowEgressAllowedHosts) {
  logger.warn(
    'WORKFLOW_EGRESS_ALLOWED_HOSTS is not set: every HTTP request from a workflow will be refused. ' +
      'Set the hosts workflows may call, or "*" to let the egress proxy decide.'
  );
}

const executor = new WorkflowExecutor(persistence, connectors, services, {
  eventBus,
  baseUrl: BASE_URL,
  // Direct egress is blocked; the SDK's HTTP steps must go through the same proxy as safeWebhookFetch,
  // and name an allowed host (the SDK cannot check addresses behind a proxy). No list: none allowed.
  egressProxy: {
    url: config.ssrf.egressProxyUrl,
    allowedHosts: config.ssrf.workflowEgressAllowedHosts,
  },
  storage,
  logger: sdkLogger,
  // ...(sandbox ? { sandbox } : {}),
  // Conditions on text this process cannot read are answered by the encryption service.
  evaluation: sealedEvaluation,
  // A sealed value written into the author's text is marked, so the text is joined into one sealed value where it is used.
  variableResolver: new SealedVariableResolver(),
  // A step's outside call that carries sealed values goes through the egress gateway; any other, as the SDK sends it.
  api: new SpacesApiAdapter(),
});

const authorizer = new XyneWorkflowAuthorizer();

export const workflowRuntime = new WorkflowRuntime<Record<string, unknown>, XyneCtx, XyneFilter>({
  persistence,
  queue: new BullQueueAdapter(),
  scheduler: new BullSchedulerAdapter(),
  services,
  connectors,
  executor,
  storage,
  // ...(sandbox ? { sandbox } : {}),
  eventBus,
  authorizer,
  logger: sdkLogger,
  config: {
    baseUrl: BASE_URL,
    defaultCronTimezone: DEFAULT_CRON_TIMEZONE,
    approval: APPROVAL_POLICY,
  },
});

export const initWorkflows = async (): Promise<void> => {
  await workflowsQueue.initialize();
  await workflowsCronQueue.initialize();
  await conversationalFlowQueue.initialize();
  logger.info('[workflows] runtime ready');
};

export const shutdownWorkflows = async (): Promise<void> => {
  await eventBus.close();
  logger.info('[workflows] runtime closed');
};
