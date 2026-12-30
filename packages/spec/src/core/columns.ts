import type { z } from 'zod';

/**
 * Which columns are unreadable: their value is carried as an `UnreadableString`, never read as
 * text. One list per table, used by both maps below, so the Zero side and the Prisma side cannot
 * disagree on a table both of them list.
 *
 * The names are checked where the schemas are known: UNREADABLE_ZERO_COLUMNS against the Zero schema
 * (backend zero/unreadableColumns.ts), UNREADABLE_PRISMA_COLUMNS against the Prisma models (backend
 * database/unreadablePrismaColumns.ts). A table, model or column name that does not exist is a compile error
 * there.
 */

const agentToolsMapping = ['specialDescription'] as const;
/** The Brain's page index: the written text derive passes on to compose (a page's name, title, one-liner, a task's text and ticket, the people it shows). */
const brainPage = ['pageSlug', 'title', 'oneLiner', 'taskText', 'ownerLabel', 'taskForLabel', 'ticketKey'] as const;
const call = ['title', 'aiSummary', 'description'] as const;
/** A call audit rule: what it says. Its short name stays readable (lists, results). */
const callAuditRule = ['content'] as const;
const callAuditResult = ['ruleContent'] as const;
const callAuditMoment = ['quote'] as const;
const callMessage = ['message'] as const;
const canvas = ['title'] as const;
const canvasComment = ['body'] as const;
const canvasCommentThread = ['anchorText'] as const;
const channel = ['callSummaryPrompt'] as const;
const channelUserStatus = ['customRecapPrompt'] as const;
const coe = ['action'] as const;
const conversation = ['initial_message_md', 'parent_message_md', 'ticket_md', 'sub_tickets_md'] as const;
// The recap's JSON, built from the summariser's reply by compose (recapSummary).
const recap = ['summary'] as const;
// A nudge's title and description (model text). Its `actions` JSON still holds the model's
// suggestions in plain form: sealed whole once the nudge mutator and engine read it as facts.
const surfaceNudge = ['title', 'description'] as const;
const delayedMessage = ['content'] as const;
const draftMessage = ['content'] as const;
// An email's subject and body (provider mail, replies). Its addresses stay plain (routing, threading).
const email = ['subject', 'body'] as const;
// A source's OAuth tokens: from the token endpoint through the egress gateway, sent out as an Authorization header's
// parts (opened inside the seal). The rest of `credentials` (expiry, channel ids) stays readable.
const externalSource = ['accessToken', 'refreshToken'] as const;
const apps = ['signingSecret'] as const;
const emailChannelPreference = ['classificationPrompt', 'priorityClassificationPrompt'] as const;
const emailDraft = ['subject', 'draftContent'] as const;
const emailSignature = ['content'] as const;
const executionItem = ['title', 'contextSummary'] as const;
const executionRunLog = ['assessment'] as const;
const impact = ['impact'] as const;
const message = ['content', 'link_preview_md'] as const;
const messageArtifact = ['messagePreview'] as const;
const messageAttachment = ['originalFilename'] as const;
const recurringCallSeries = ['description'] as const;
const rca = ['title', 'summary', 'rootCause'] as const;
const scheduledMessage = ['title', 'messageContent'] as const;
const sdlcItemComment = ['body', 'anchorQuote'] as const;
// A call-summary template's prompts (system prompt sent to the summariser, auto-pick hint).
const summaryTemplate = ['systemPrompt', 'autoTriggerPrompt'] as const;
const tag = ['reason'] as const;
const subTicket = ['title', 'description'] as const;
const ticket = ['title', 'description'] as const;
const ticketDescription = ['description'] as const;
const user = ['statusContent'] as const;
const userPreference = ['askai_custom_instruction'] as const;
const userSkill = ['description', 'instructions'] as const;
const userPresence = ['statusContent'] as const;
const workspaceJoinRequest = ['reviewNote'] as const;
const formEntityValue = ['textValue'] as const;


/**
 * Per Zero table, the columns a mutator defined with defineContractMutator reads as
 * `UnreadableString`: it can carry them, it cannot read them. Every other column passes through.
 */
export const UNREADABLE_ZERO_COLUMNS = {
  agent_tools_mappings: agentToolsMapping,
  calls: call,
  canvas_comment_threads: canvasCommentThread,
  canvas_comments: canvasComment,
  canvases: canvas,
  channel_user_status: channelUserStatus,
  channels: channel,
  coes: coe,
  conversations: conversation,
  delayed_messages: delayedMessage,
  draft_messages: draftMessage,
  email_drafts: emailDraft,
  emails: email,
  email_channel_preferences: emailChannelPreference,
  email_signatures: emailSignature,
  form_entity_values: formEntityValue,
  impacts: impact,
  message_artifacts: messageArtifact,
  message_attachments: messageAttachment,
  messages: message,
  rcas: rca,
  recurring_call_series: recurringCallSeries,
  recaps: recap,
  sdlc_item_comments: sdlcItemComment,
  sub_tickets: subTicket,
  summary_templates: summaryTemplate,
  surface_nudges: surfaceNudge,
  ticket_descriptions: ticketDescription,
  tickets: ticket,
  user_presence: userPresence,
  user_preferences: userPreference,
  users: user,
} as const;

/**
 * Per Prisma model, the columns whose value the backend carries but does not read: the unreadable
 * layer (backend database/unreadableLayer.ts) returns them from `db` as `UnreadableString` and
 * stores the value an `UnreadableString` holds when one is written. Every column not listed is
 * plain text.
 *
 * Any model can be listed, whatever its Postgres schema (public, workflow, non_zero). Two lists
 * must stay inside this one (backend unreadableColumnsProblems checks both): UNREADABLE_ZERO_COLUMNS, and
 * the encryption service's encrypted_field_configs (what it encrypts at rest).
 */
export const UNREADABLE_PRISMA_COLUMNS = {
  AgentToolsMapping: agentToolsMapping,
  Apps: apps,
  BrainPage: brainPage,
  Call: call,
  CallAuditRule: callAuditRule,
  CallAuditResult: callAuditResult,
  CallAuditMoment: callAuditMoment,
  CallMessage: callMessage,
  Canvas: canvas,
  CanvasComment: canvasComment,
  CanvasCommentThread: canvasCommentThread,
  Channel: channel,
  ChannelUserStatus: channelUserStatus,
  COE: coe,
  Conversation: conversation,
  Recap: recap,
  SurfaceNudge: surfaceNudge,
  DelayedMessage: delayedMessage,
  DraftMessage: draftMessage,
  Email: email,
  EmailChannelPreference: emailChannelPreference,
  EmailDraft: emailDraft,
  EmailSignature: emailSignature,
  ExternalSource: externalSource,
  FormEntityValues: formEntityValue,
  ExecutionItem: executionItem,
  ExecutionRunLog: executionRunLog,
  Impact: impact,
  Message: message,
  MessageArtifact: messageArtifact,
  MessageAttachment: messageAttachment,
  RCA: rca,
  RecurringCallSeries: recurringCallSeries,
  ScheduledMessage: scheduledMessage,
  SdlcItemComment: sdlcItemComment,
  SubTicket: subTicket,
  SummaryTemplate: summaryTemplate,
  Ticket: ticket,
  Tag: tag,
  TicketDescription: ticketDescription,
  User: user,
  UserPreference: userPreference,
  UserSkill: userSkill,
  WorkspaceJoinRequest: workspaceJoinRequest,
  UserPresence: userPresence,
} as const;

/**
 * Per Prisma model, its Json and text[] columns with unreadable strings inside, as one object
 * schema: a field per column, unreadableString() at each leaf that may be encrypted at rest
 * (core/stored-json.ts). Each such leaf is a path, as a request rule names fields:
 *
 *   SurfaceNudge: z.object({ actions: z.array(z.object({ id: z.string(), label: unreadableString() })).nullable() })
 *   → actions[].label        (a text[] column: tags: z.array(unreadableString()) → tags[])
 *
 * The backend reads those leaves as `UnreadableString` and its types say so (the schema's output
 * type); every other value in the column keeps its type and is read as it is. Which of the paths
 * are encrypted at rest is the encryption config's, by the same paths; a path it lists must be
 * one declared here. Only Json / Json? and String[] columns can be listed (backend
 * database/unreadablePrismaColumns.ts checks the names when it compiles). A model that is a Zero
 * table too has the same schema in UNREADABLE_ZERO_JSON_COLUMNS.
 */
export const UNREADABLE_PRISMA_JSON_COLUMNS = {} as const satisfies Readonly<Record<string, z.ZodObject>>;

/** UNREADABLE_PRISMA_JSON_COLUMNS for the Zero tables, by table: write a schema once and use it in both. */
export const UNREADABLE_ZERO_JSON_COLUMNS = {} as const satisfies Readonly<Record<string, z.ZodObject>>;
