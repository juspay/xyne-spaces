/**
 * What TypeScript knows about `db` once the unreadable layer is on (unreadableLayer.ts):
 *
 * - `Db`: the client. Reads return the sealed columns (UNREADABLE_PRISMA_COLUMNS) as `UnreadableString`;
 *   the writes of a sealed model also take an `UnreadableString` for its sealed columns.
 * - `DbTx`: the `tx` of `db.$transaction(async (tx) => ...)`, the same for reads and writes.
 * - `DbMessage`, `DbTicket`, ... (one per sealed model): a row as `db` returns it (`Message`, with
 *   `content: UnreadableString`); `DbTicket<{ include: ... }>` for one read with relations.
 *
 * Use these instead of `PrismaClient`, `Prisma.TransactionClient` and the generated types of the
 * sealed models outside src/database: those say `string` where the value is an
 * `UnreadableString` (.eslintrc.cjs enforces it).
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import type { UnreadableString } from '@xyne/spec';
import type { UnreadablePrismaColumn, UnreadablePrismaModel } from './unreadablePrismaColumns';
import { unreadableReads } from './unreadableLayer';

const applyReads = (client: PrismaClient) => client.$extends(unreadableReads);
type Extended = ReturnType<typeof applyReads>;

type Key<M extends Prisma.ModelName> = Uncapitalize<M>;
/** Every model whose writes take a box somewhere. */
type BoxModel = UnreadablePrismaModel;
type SealedKey = Key<BoxModel>;
type Delegate<M extends BoxModel> = Extended[Key<M>];
/** The columns of `M` a write may carry a box in. */
type BoxColumn<M extends BoxModel> = UnreadablePrismaColumn<M>;

/** A write value where the sealed columns `C` also take an `UnreadableString`. */
type BoxIn<V, C extends PropertyKey> = V extends readonly (infer E)[]
  ? BoxIn<E, C>[]
  : V extends object
    ? { [K in keyof V]: K extends C ? V[K] | UnreadableString | { set: UnreadableString } : V[K] }
    : V;

/** Write args with their `data` / `create` / `update` taking boxes. */
type WithBox<A, C extends PropertyKey> = {
  [K in keyof A]: K extends 'data' | 'create' | 'update' ? BoxIn<A[K], C> : A[K];
};

type WriteOperation = 'create' | 'createMany' | 'createManyAndReturn' | 'update' | 'updateMany' | 'upsert';

/** The same writes, taking an `UnreadableString` for the sealed columns (unwrapped by the layer). */
type BoxWrites<M extends BoxModel> = {
  [O in WriteOperation]: <A extends WithBox<Prisma.Args<Delegate<M>, O>, BoxColumn<M>>>(
    args: A,
  ) => Prisma.PrismaPromise<Prisma.Result<Delegate<M>, A, O>>;
};

type SealedDelegates = { [M in BoxModel as Key<M>]: Delegate<M> & BoxWrites<M> };

type TransactionOptions = {
  maxWait?: number;
  timeout?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
};

/** The `tx` of an interactive transaction. */
export type DbTx = Omit<Extended, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends' | SealedKey> &
  SealedDelegates;

/** The backend's database client (`db`, `readReplicaDb`, `DatabaseClient.getInstance()`). */
export type Db = Omit<Extended, '$transaction' | SealedKey> &
  SealedDelegates & {
    $transaction<P extends Prisma.PrismaPromise<unknown>[]>(
      queries: [...P],
      options?: { isolationLevel?: Prisma.TransactionIsolationLevel },
    ): Promise<{ [K in keyof P]: Awaited<P[K]> }>;
    // Last: `Parameters<typeof db.$transaction>` reads the last overload, and code derives the
    // tx type from it.
    $transaction<R>(fn: (tx: DbTx) => Promise<R>, options?: TransactionOptions): Promise<R>;
  };

/** Either client, for a helper that runs inside or outside a transaction. */
export type DbOrTx = Db | DbTx;

/**
 * A row of model `M` as `db` returns it, read with args `A` (`{ include: ... }` / `{ select: ... }`,
 * none for the plain row): Prisma's row / `<M>GetPayload<A>` with the sealed columns, nested ones
 * too, as `UnreadableString`. Code uses the per-model names below.
 */
type DbRow<M extends Prisma.ModelName, A = object> = Prisma.Result<Extended[Key<M>], A, 'findFirstOrThrow'>;

// One per sealed model: `DbTicket` is a ticket row, `DbTicket<{ include: { ... } }>` one read with
// relations. Models without sealed columns keep Prisma's own types.
export type DbAgentToolsMapping<A = object> = DbRow<'AgentToolsMapping', A>;
// No sealed column of its own; its agentToolsMappings include is sealed.
export type DbAgent<A = object> = DbRow<'Agent', A>;
export type DbBrainPage<A = object> = DbRow<'BrainPage', A>;
export type DbCall<A = object> = DbRow<'Call', A>;
// No sealed column of its own; its rules include is sealed.
export type DbCallAuditRuleBook<A = object> = DbRow<'CallAuditRuleBook', A>;
export type DbCallAuditRule<A = object> = DbRow<'CallAuditRule', A>;
// No sealed column of its own; its results include is sealed.
export type DbCallAudit<A = object> = DbRow<'CallAudit', A>;
export type DbCallAuditResult<A = object> = DbRow<'CallAuditResult', A>;
export type DbCallAuditMoment<A = object> = DbRow<'CallAuditMoment', A>;
export type DbCallMessage<A = object> = DbRow<'CallMessage', A>;
export type DbCanvas<A = object> = DbRow<'Canvas', A>;
export type DbCanvasComment<A = object> = DbRow<'CanvasComment', A>;
export type DbCanvasCommentThread<A = object> = DbRow<'CanvasCommentThread', A>;
export type DbChannel<A = object> = DbRow<'Channel', A>;
export type DbChannelUserStatus<A = object> = DbRow<'ChannelUserStatus', A>;
export type DbCOE<A = object> = DbRow<'COE', A>;
export type DbCollection<A = object> = DbRow<'Collection', A>;
export type DbConversation<A = object> = DbRow<'Conversation', A>;
export type DbDashboard<A = object> = DbRow<'Dashboard', A>;
export type DbDynamicDashboard<A = object> = DbRow<'DynamicDashboard', A>;
export type DbRecap<A = object> = DbRow<'Recap', A>;
export type DbSurfaceNudge<A = object> = DbRow<'SurfaceNudge', A>;
export type DbDelayedMessage<A = object> = DbRow<'DelayedMessage', A>;
export type DbDraftMessage<A = object> = DbRow<'DraftMessage', A>;
export type DbEmail<A = object> = DbRow<'Email', A>;
export type DbFormEntityValues<A = object> = DbRow<'FormEntityValues', A>;
export type DbEmailChannelPreference<A = object> = DbRow<'EmailChannelPreference', A>;
export type DbEmailDraft<A = object> = DbRow<'EmailDraft', A>;
export type DbEmailSignature<A = object> = DbRow<'EmailSignature', A>;
export type DbExternalSource<A = object> = DbRow<'ExternalSource', A>;
export type DbExecutionItem<A = object> = DbRow<'ExecutionItem', A>;
export type DbExecutionRunLog<A = object> = DbRow<'ExecutionRunLog', A>;
export type DbImpact<A = object> = DbRow<'Impact', A>;
export type DbLink<A = object> = DbRow<'Link', A>;
export type DbMessage<A = object> = DbRow<'Message', A>;
export type DbMessageArtifact<A = object> = DbRow<'MessageArtifact', A>;
export type DbMessageAttachment<A = object> = DbRow<'MessageAttachment', A>;
export type DbRCA<A = object> = DbRow<'RCA', A>;
export type DbRecurringCallSeries<A = object> = DbRow<'RecurringCallSeries', A>;
export type DbRole<A = object> = DbRow<'Role', A>;
export type DbScheduledMessage<A = object> = DbRow<'ScheduledMessage', A>;
export type DbSdlcItemComment<A = object> = DbRow<'SdlcItemComment', A>;
export type DbSdlcTrack<A = object> = DbRow<'SdlcTrack', A>;
export type DbSubTicket<A = object> = DbRow<'SubTicket', A>;
export type DbSummaryTemplate<A = object> = DbRow<'SummaryTemplate', A>;
export type DbTag<A = object> = DbRow<'Tag', A>;
export type DbTicket<A = object> = DbRow<'Ticket', A>;
export type DbTicketDescription<A = object> = DbRow<'TicketDescription', A>;
export type DbUser<A = object> = DbRow<'User', A>;
export type DbUserPreference<A = object> = DbRow<'UserPreference', A>;
export type DbUserSkill<A = object> = DbRow<'UserSkill', A>;
export type DbWorkspaceJoinRequest<A = object> = DbRow<'WorkspaceJoinRequest', A>;
export type DbApps<A = object> = DbRow<'Apps', A>;
export type DbUserPresence<A = object> = DbRow<'UserPresence', A>;
export type DbWorkspace<A = object> = DbRow<'Workspace', A>;

/** Every model with unreadable columns has its name above: a model added to UNREADABLE_PRISMA_COLUMNS without one fails here. */
type Named = {
  AgentToolsMapping: DbAgentToolsMapping; Apps: DbApps; BrainPage: DbBrainPage; Call: DbCall; CallAuditRuleBook: DbCallAuditRuleBook; CallAuditRule: DbCallAuditRule;
  CallAudit: DbCallAudit; CallAuditResult: DbCallAuditResult; CallAuditMoment: DbCallAuditMoment; CallMessage: DbCallMessage; Canvas: DbCanvas; CanvasComment: DbCanvasComment; CanvasCommentThread: DbCanvasCommentThread;
  Channel: DbChannel; ChannelUserStatus: DbChannelUserStatus; COE: DbCOE; Collection: DbCollection;
  Conversation: DbConversation; Dashboard: DbDashboard; DynamicDashboard: DbDynamicDashboard; Recap: DbRecap; SurfaceNudge: DbSurfaceNudge; DelayedMessage: DbDelayedMessage; DraftMessage: DbDraftMessage;
  Email: DbEmail; EmailChannelPreference: DbEmailChannelPreference; EmailDraft: DbEmailDraft; EmailSignature: DbEmailSignature; FormEntityValues: DbFormEntityValues;
  ExecutionItem: DbExecutionItem; ExternalSource: DbExternalSource; ExecutionRunLog: DbExecutionRunLog; Impact: DbImpact; Link: DbLink; Message: DbMessage; MessageArtifact: DbMessageArtifact;
  MessageAttachment: DbMessageAttachment; RCA: DbRCA; RecurringCallSeries: DbRecurringCallSeries; Role: DbRole; ScheduledMessage: DbScheduledMessage;
  SdlcItemComment: DbSdlcItemComment; SdlcTrack: DbSdlcTrack; SubTicket: DbSubTicket; SummaryTemplate: DbSummaryTemplate; Tag: DbTag; Ticket: DbTicket; TicketDescription: DbTicketDescription;
  User: DbUser; UserPreference: DbUserPreference; UserSkill: DbUserSkill; WorkspaceJoinRequest: DbWorkspaceJoinRequest; UserPresence: DbUserPresence; Workspace: DbWorkspace;
};
export const UNREADABLE_MODELS_NAMED: [Exclude<UnreadablePrismaModel, keyof Named>] extends [never] ? true : never = true;
