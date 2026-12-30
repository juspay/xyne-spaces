import { type Named, route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableJson, unreadableString } from '../../../../core/unreadable-string.js';

// ─── Xyne Apps workflows (/apps/workflows/...), bot token ─────────────────────────────────────────
// The bot side of the workflow engine (@xyne/workflow-sdk): start a run through its API trigger,
// answer a run's wait, and hold a conversation with a conversational flow. The engine is the
// package's; these are its route definitions' wire format, written out. The backend checks at
// compile time that each schema here is exactly the package's own type (api/apps/workflows), so an
// SDK bump that changes one fails the build instead of the answer.
//
// Every route needs the install's `workflows:start` scope, and the workflow it acts on must be in
// the bot's workspace and attached to the install (else 404 `{ error: 'Workflow not found' }`).
// Refusals are `{ error }` (workflowError) unless a route says otherwise, a request that breaks its
// contract included (400). Before the route: 403 `{ error: 'missing_permission', required, granted,
// reason?, message? }` without the scope, 429 `{ success: false, error, timestamp }` over the rate limit.
//
// Loose on purpose, and only where a workflow defines the shape at runtime: the trigger's payload,
// a wait's delivered payload, a conversation's `context` and `values`, the `outcome` it concludes
// with, a form field's own attributes (turnField) and an answered field's `value`.

/** Every refusal the package and the host answer with (400, 403, 404, 501, 500): the message. */
export const workflowError = z.object({ error: z.string() });

/** A workflow-defined value: its shape is the workflow's input schema or form, known only at runtime. */
const workflowDefined = z.record(z.string(), z.unknown());

// ── A conversation, a turn at a time (the package's conversational-flow `Turn`) ──

export const turnStatus = z.enum(['awaiting_reply', 'working', 'finished', 'handed_off', 'failed', 'ended']);

export const turnMessage = z.object({
  role: z.literal('assistant'),
  /** `agent` when an agent wrote it; `flow` when the author did. */
  source: z.enum(['flow', 'agent']),
  text: z.string(),
  /** The heading shown above it, e.g. "Payments › Charges". */
  header: z.string().optional(),
});

export const turnOption = z.object({
  id: z.string(),
  label: z.string(),
  /** `back` returns to a screen above; `finish` ends the conversation; `next` goes on. */
  kind: z.enum(['next', 'back', 'finish']),
});

/** A form field as the step declared it: its name and type, and whatever else the step's form gives it. */
export const turnField = z.looseObject({ name: z.string(), type: z.string() });

export const turnReply = z.object({
  options: z.array(turnOption),
  /** Whether a plain `text` answer is taken, what the box is for, and which field it fills. */
  text: z.object({ allowed: z.boolean(), label: z.string().optional(), fills: z.string().optional() }),
  fields: z.array(turnField).optional(),
  /** What the answers are for, in the author's own word (e.g. `feedback`). */
  purpose: z.string().optional(),
});

const turnEventVariants = [
  z.object({ type: z.literal('tapped'), optionId: z.string(), label: z.string(), purpose: z.string().optional() }),
  z.object({ type: z.literal('typed'), text: z.string(), purpose: z.string().optional() }),
  z.object({
    type: z.literal('routed'),
    to: z.string().optional(),
    title: z.string().optional(),
    reason: z.string().optional(),
    confidence: z.number().optional(),
    by: z.string().optional(),
  }),
  z.object({ type: z.literal('looked_up'), name: z.string(), ok: z.boolean(), status: z.number().optional(), ms: z.number().optional() }),
  z.object({
    type: z.literal('answered'),
    purpose: z.string().optional(),
    /** `value` is what the person gave the workflow's field: its type is the field's. */
    fields: z.array(z.object({ name: z.string(), label: z.string().optional(), value: z.unknown() })),
  }),
  z.object({ type: z.literal('handed_back'), to: z.string(), title: z.string().optional(), purpose: z.string().optional() }),
] as const;

/** What happened since the last reply: what they tapped or typed, how it was routed. */
export const turnEvent = z.discriminatedUnion('type', [...turnEventVariants]);

export const transcriptEntry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('asked'), turnId: z.string(), text: z.string(), screen: z.string().optional() }),
  ...turnEventVariants,
]);

export const turnScreen = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['menu', 'message', 'input', 'ask-ai', 'router', 'end', 'handoff', 'custom']),
  /** Titles of the screens they came through, the first screen first and this one last. */
  path: z.array(z.string()),
});

/** One turn of a conversation: what is asked now, how to answer, and what happened since the last answer. */
const turnShape = z.object({
  conversationId: z.string(),
  /** The step waiting for this reply. Answer with it; null when nothing is asked. */
  turnId: z.string().nullable(),
  status: turnStatus,
  screen: turnScreen.optional(),
  messages: z.array(turnMessage),
  reply: turnReply.optional(),
  events: z.array(turnEvent),
  /** What the conversation concluded, once finished: the workflow's own result. */
  outcome: workflowDefined.optional(),
  /** Set when `status` is `handed_off`: the conversation so far, for the person who takes it. */
  handoff: z.object({ context: z.array(transcriptEntry) }).optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
  /** When still working: how soon asking again is worthwhile. */
  retryAfterMs: z.number().optional(),
});
export interface TurnSchema extends Named<typeof turnShape> {}
export const turn: TurnSchema = turnShape;

/**
 * A conversation's server-sent events (`stream: true`, or `?stream` on the read): one frame per
 * event, `event: <type>` and `data: <the event as JSON>`, with `: keepalive` comments between. A
 * `turn` on connecting and each time it moves on; `error` when it fails after the 200 was sent.
 */
export const conversationStreamEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('turn'), turn }),
  z.object({ type: z.literal('working'), kind: z.enum(['router', 'agent', 'step']), step: z.string(), title: z.string().optional() }),
  z.object({ type: z.literal('text'), delta: z.string() }),
  z.object({ type: z.literal('thinking') }),
  z.object({ type: z.literal('tool'), tool: z.string(), phase: z.enum(['start', 'end']) }),
  z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
]);

/** 409: the answer is for a turn that is no longer open and is not a retry of the answer it got; the turn now. */
export const conversationConflict = z.object({ error: z.string(), turn });

/**
 * How long to wait for the next turn, in milliseconds: a number, or a numeric string (read as its
 * number; anything else is the default, as the package reads it).
 */
const waitMs = z.union([z.number(), z.string()]);

// ── A run's wait, answered from outside (the package's `DeliveryOutcome`) ──

/** 202 `applied`; 200 `ignored` (understood and dropped on purpose: stop, do not retry). */
export const deliveryAccepted = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('applied'), nodePath: z.string() }),
  z.object({ kind: z.literal('ignored'), reason: z.enum(['duplicate', 'already_answered', 'superseded', 'run_ended']) }),
]);

/** 404 `unknown`, 409 `not_ready`, 400 `ambiguous` (send `nodePath`), 422 `invalid` (the payload's issues). */
export const deliveryRefused = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unknown') }),
  z.object({ kind: z.literal('not_ready') }),
  z.object({ kind: z.literal('ambiguous'), nodePaths: z.array(z.string()).readonly() }),
  z.object({ kind: z.literal('invalid'), issues: z.array(z.object({ path: z.string(), message: z.string() })).readonly() }),
]);

const conversationParams = z.object({ id: z.string() });

/** `/apps/workflows`: workflow runs and conversations for bots. Key order is the mount order. */
export const workflows = route('/workflows', {
  /**
   * Start a run through the workflow's API trigger. Multipart (or JSON): the text fields and the
   * files (any field name, up to 10, stored as they arrive) are the trigger's payload, read
   * against the workflow's input schema. 201 `{ executionId }`; 400 (a refused file, a payload
   * the trigger refuses), 404 (no such workflow, not attached), 501 (no storage configured).
   */
  trigger: {
    method: 'POST',
    path: '/v2/workflows/:workflowId/trigger/v2',
    params: z.object({ workflowId: z.string() }),
    /** The trigger's payload: its shape is the workflow's input schema, known only at runtime. */
    body: z.unknown(),
    response: z.object({ executionId: z.string() }),
  },
  /**
   * `trigger` as the transit proxy (ingress) sends it: the bot's JSON payload, whole, as one
   * encrypted JSON text in `input`, which the backend has split by the encryption service before
   * the workflow engine reads it. A bot calling the backend without the proxy keeps `trigger`.
   */
  triggerSealed: {
    method: 'POST',
    path: '/v2/workflows/:workflowId/trigger/v2/sealed',
    params: z.object({ workflowId: z.string() }),
    body: z.object({ input: unreadableJson(workflowDefined) }),
    response: z.object({ executionId: z.string() }),
    sourceToDerived: { input: {} },
  },
  /**
   * Answer a run's wait (step `stepId`): JSON, or multipart with files. `nodePath` picks the
   * parked node when the step id has more than one; `fence` (an integer) the attempt it answers;
   * the `x-delivery-id` header makes a retry a duplicate. The answer is the outcome
   * (deliveryAccepted, or deliveryRefused with its status).
   */
  wait: {
    method: 'POST',
    path: '/executions/:execId/waits/:stepId',
    params: z.object({ execId: z.string(), stepId: z.string() }),
    query: z.object({ nodePath: z.string().optional(), fence: z.string().optional() }),
    /** What the wait receives: its shape is the gate's contract in the workflow, known only at runtime. */
    body: z.unknown(),
    response: deliveryAccepted,
  },
  /** `wait` as the transit proxy sends it: the bot's JSON answer, whole, as one encrypted JSON text in `input` (see triggerSealed). */
  waitSealed: {
    method: 'POST',
    path: '/executions/:execId/waits/:stepId/sealed',
    params: z.object({ execId: z.string(), stepId: z.string() }),
    query: z.object({ nodePath: z.string().optional(), fence: z.string().optional() }),
    body: z.object({ input: unreadableJson(workflowDefined) }),
    response: deliveryAccepted,
    sourceToDerived: { input: {} },
  },
  /**
   * Start a conversation (`workflowId`, with the trigger's `context`), answer its open turn
   * (`conversationId`, `turnId` and `choice` / `text` / `values`), or ask for the current turn
   * (`conversationId` alone). 201 (started) or 200 with the turn, waiting up to `waitMs` (default
   * 20s) for it; with `stream: true`, server-sent events (conversationStreamEvent) until it is the
   * person's move. 400 workflowError, 409 conversationConflict.
   *
   * The typed answer is text, and the form's `values` and the trigger's `context` are shaped by the
   * workflow: the transit proxy encrypts the text and seals each of the two whole, and they are
   * split before the package reads them (workflowsV2/encryption/workflowForm.ts).
   */
  converse: {
    method: 'POST',
    path: '/conversations',
    body: z.object({
      workflowId: z.string().nullish(),
      conversationId: z.string().nullish(),
      turnId: z.string().nullish(),
      choice: z.string().nullish(),
      text: unreadableString().nullish(),
      values: unreadableJson(workflowDefined).nullish(),
      context: unreadableJson(workflowDefined).nullish(),
      waitMs: waitMs.nullish(),
      stream: z.boolean().nullish(),
    }),
    sourceToDerived: { text: {}, values: {}, context: {} },
    response: turn,
    stream: true,
  },
  /**
   * A conversation's current turn, waiting up to `waitMs` (default 0) while it is working; with
   * `stream` (any value but `false`), server-sent events (conversationStreamEvent) to its end.
   */
  get: {
    method: 'GET',
    path: '/conversations/:id',
    params: conversationParams,
    query: z.object({ waitMs: z.string().optional(), stream: z.string().optional() }),
    response: turn,
    stream: true,
  },
  /** End a conversation: its final turn. */
  end: {
    method: 'POST',
    path: '/conversations/:id/end',
    params: conversationParams,
    response: turn,
  },
});
