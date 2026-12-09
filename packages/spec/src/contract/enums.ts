// The enums the definitions in contract/ use (route and mutator schemas), and only those. A new enum
// goes here only when a definition needs it; enums only the clients use stay in @xyne/shared, which
// re-exports this file.

// @ts-ignore TS1294
export enum TicketStatusV2 {
  TODO = 'TODO',
  STARTED = 'STARTED',
  PAUSED = 'PAUSED',
  CANCELLED = 'CANCELLED',
  COMPLETED = 'COMPLETED',
}

// Gmail-style per-user mailbox location for a ticket (see ticketUserMailboxTable).
// ARCHIVED = removed from Inbox but still in All Mail. Absence of a row = INBOX.
// @ts-ignore TS1294
export enum MailboxState {
  INBOX = 'INBOX',
  ARCHIVED = 'ARCHIVED',
  SPAM = 'SPAM',
}

// @ts-ignore TS1294
export enum TicketPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  CRITICAL = 'CRITICAL',
}

// @ts-ignore TS1294
export enum AutoDraftMode {
  OFF = 'OFF',
  DRAFT = 'DRAFT',
}

// @ts-ignore TS1294
export enum TicketReferenceRelation {
  LINKED = 'LINKED',
  DUPLICATE_CONFIRMED = 'DUPLICATE_CONFIRMED',
  DUPLICATE_POSSIBLE = 'DUPLICATE_POSSIBLE',
  MERGED_INTO = 'MERGED_INTO',
}

// @ts-ignore TS1294
export enum EmailMergeMode {
  DISABLED = 'DISABLED',
  ENABLED = 'ENABLED',
}

// @ts-ignore TS1294
export enum SlackDeskTriggerMode {
  ALL_MESSAGES = 'ALL_MESSAGES',
  MENTION_ONLY = 'MENTION_ONLY',
}

// @ts-ignore TS1294
export enum UserResponsibility {
  MANAGER = 'MANAGER',
  TEAM_LEAD = 'TEAM_LEAD',
  MEMBER = 'MEMBER',
  PR_REVIEWER = 'PR_REVIEWER',
  QA = 'QA',
}

// @ts-ignore TS1294
export enum RotationInterval {
  WEEKLY = 'WEEKLY',
  BIWEEKLY = 'BIWEEKLY',
  MONTHLY = 'MONTHLY',
}

// @ts-ignore TS1294
export enum ChannelRole {
  ADMIN = 'ADMIN',
  MEMBER = 'MEMBER',
}

/** Whether agents answer channel questions nobody tagged them in. SHADOW decides and posts nothing. */
// @ts-ignore TS1294
export enum AgentProactivityMode {
  OFF = 'OFF',
  ANSWER = 'ANSWER',
  SHADOW = 'SHADOW',
}

// @ts-ignore TS1294
export enum ChannelVisibility {
  PUBLIC = 'PUBLIC',
  PRIVATE = 'PRIVATE',
}

// @ts-ignore TS1294
export enum CalendarVisibility {
  PUBLIC = 'PUBLIC',
  PRIVATE = 'PRIVATE',
}

// @ts-ignore TS1294
export enum ChannelAddUserPolicy {
  EVERYONE = 'EVERYONE',
  ADMINS_ONLY = 'ADMINS_ONLY',
}

// @ts-ignore TS1294
export enum ChannelSortOrder {
  UNREAD = 'UNREAD',
  RECENCY = 'RECENCY',
  ALPHABETICAL = 'ALPHABETICAL',
}

// @ts-ignore TS1294
export enum ChannelFilterMode {
  ACTIVE = 'ACTIVE',
  UNREADS = 'UNREADS',
  MENTIONS = 'MENTIONS',
  ALL = 'ALL',
}

// @ts-ignore TS1294
export enum MessageType {
  USER = 'USER',
  BOT = 'BOT',
  SYSTEM = 'SYSTEM',
  FORWARDED = 'FORWARDED',
}

// @ts-ignore TS1294
export enum OrgRole {
  OWNER = 'OWNER',
  ADMIN = 'ADMIN',
  MEMBER = 'MEMBER',
  VIEWER = 'VIEWER',
  COMMUNITY_MEMBER = 'COMMUNITY_MEMBER',
  GUEST = 'GUEST',
}

// @ts-ignore TS1294
export enum WorkspaceRole {
  OWNER = 'OWNER',
  ADMIN = 'ADMIN',
  MEMBER = 'MEMBER',
  GUEST = 'GUEST',
  COMMUNITY_MEMBER = 'COMMUNITY_MEMBER',
}

// @ts-ignore TS1294
export enum ActivityClassification {
  ACTIONABLE = 'ACTIONABLE',
  FYI = 'FYI',
  SKIP = 'SKIP',
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  ERROR = 'ERROR',
}

// @ts-ignore TS1294
export enum CallType {
  AUDIO = 'AUDIO',
  VIDEO = 'VIDEO',
  HEADLESS = 'HEADLESS'
}

// @ts-ignore TS1294
export enum CallVisibility {
  PUBLIC = 'PUBLIC',
  PRIVATE = 'PRIVATE',
}

// @ts-ignore TS1294
export enum RecordingType {
  AUDIO_ONLY = 'AUDIO_ONLY',
  AUDIO_SCREEN = 'AUDIO_SCREEN',
  AUDIO_VIDEO = 'AUDIO_VIDEO',
}

// @ts-ignore TS1294
export enum RingStatus {
  CALLING = 'CALLING',
  RINGING = 'RINGING',
  BUSY = 'BUSY',
}

// Set on a participant of a scheduled call that should not ring once it starts. Null (the
// default, and every ad-hoc call) rings.
// @ts-ignore TS1294
export enum CallRingNotification {
  DISABLED = 'DISABLED',
}

// @ts-ignore TS1294
export enum MeetingStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  DECLINED = 'DECLINED',
  MAYBE = 'MAYBE',
  HIDDEN = 'HIDDEN',
}

// @ts-ignore TS1294
export enum AppIncomingWebhookType {
  SLACK = 'SLACK',
  SENTINELONE = 'SENTINELONE',
  AMAZON_SNS = 'AMAZON_SNS',
  PINGDOM = 'PINGDOM',
  GCP = 'GCP',
  HUBSPOT = 'HUBSPOT',
}

// @ts-ignore TS1294
export enum AppIncomingWebhookAction {
  MESSAGE = 'MESSAGE',
  TICKET = 'TICKET',
}

// @ts-ignore TS1294
export enum CommandType {
  COMMAND = 'COMMAND',
  SHORTCUT = 'SHORTCUT',
}

// @ts-ignore TS1294
export enum CommandAccessibility {
  CHAT = 'CHAT',
  THREAD = 'THREAD',
  BOTH = 'BOTH',
  MESSAGE = 'MESSAGE',
  GLOBAL = 'GLOBAL',
}

// @ts-ignore TS1294
export enum AccessType {
  ADMIN = 'ADMIN',
  READ = 'READ',
  WRITE = 'WRITE',
}

// @ts-ignore TS1294
export enum PRStatusEvent {
  CREATED = 'CREATED',
  UPDATED = 'UPDATED',
  MERGED = 'MERGED',
  DECLINED = 'DECLINED',
  DELETED = 'DELETED',
}

// @ts-ignore TS1294
export enum CanvasVisibility {
  PUBLIC = 'PUBLIC',
  PRIVATE = 'PRIVATE',
}

// @ts-ignore TS1294
export enum CanvasRole {
  OWNER = 'OWNER',
  EDITOR = 'EDITOR',
  VIEWER = 'VIEWER',
}

// @ts-ignore TS1294
export enum CanvasCommentThreadStatus {
  OPEN = 'OPEN',
  RESOLVED = 'RESOLVED',
}

// @ts-ignore TS1294
export enum BookmarkEntityType {
  MESSAGE = 'MESSAGE',
  CONVERSATION = 'CONVERSATION',
  TICKET = 'TICKET',
  CANVAS = 'CANVAS',
}

// @ts-ignore TS1294
export enum FormFieldType {
  STRING = 'STRING',
  NUMBER = 'NUMBER',
  BOOLEAN = 'BOOLEAN',
  DATE = 'DATE',
  SINGLE_SELECT = 'SINGLE_SELECT',
  MULTI_SELECT = 'MULTI_SELECT',
  USER = 'USER',
  DOC = 'DOC',
  TICKET = 'TICKET',
}

/**
 * Max scope fields on EmailChannelPreference.duplicateScopeConfig. Enforced in the
 * desk settings picker, both Zero mutators, and the duplicate service's parser —
 * a config over the limit is treated as malformed and detection falls back to
 * project-wide, so the three must agree.
 */
export const MAX_DUPLICATE_SCOPE_FIELDS = 5;

/**
 * Largest duplicate-detection window a desk may configure (days, 10 years). Enforced
 * identically by the duplicate service's config parser, both Zero mutators, and the
 * desk settings UI — the four must agree or saves validate in one place and reject
 * in another.
 */
export const MAX_DUPLICATE_LOOKBACK_DAYS = 3650;

// @ts-ignore TS1294
export enum FormContextType {
  BOARD = 'BOARD',
  RELEASE_CHANGE = 'RELEASE_CHANGE',
  STAGE = 'STAGE',
  WORKSPACE = 'WORKSPACE',
}

// @ts-ignore TS1294
export enum BoardType {
  DEFAULT = 'DEFAULT',
  RELEASE = 'RELEASE',
  NON_LINEAR = 'NON_LINEAR',
  FLOW = 'FLOW',
}

// @ts-ignore TS1294
export enum FormEntityType {
  TICKET = 'TICKET',
  SUB_TICKET = 'SUB_TICKET',
  CHANNEL = 'CHANNEL',
  RELEASE_MIGRATION_FORM = "RELEASE_MIGRATION_FORM",
  RELEASE_ENV_FORM = "RELEASE_ENV_FORM",
}

// @ts-ignore TS1294
export enum TicketStageRequestStatus {
  DRAFT = 'DRAFT',
  SUBMITTED = 'SUBMITTED',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

// @ts-ignore TS1294
export enum RCAStatus {
  DRAFT = 'DRAFT',
  IN_REVIEW = 'IN_REVIEW',
  APPROVED = 'APPROVED',
  CLOSED = 'CLOSED',
}

// @ts-ignore TS1294
export enum COEStatus {
  OPEN = 'OPEN',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
}

// @ts-ignore TS1294
export enum SEVERITY {
  SEV_1 = 'SEV_1',
  SEV_2 = 'SEV_2',
  SEV_3 = 'SEV_3',
}

// @ts-ignore TS1294
export enum AttributionConfidence {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
}

// @ts-ignore TS1294
export enum ReleaseTrackingMode {
  COMMIT_RANGE = 'COMMIT_RANGE',
  VERSION = 'VERSION',
}

// Saved Views Enums

// @ts-ignore TS1294
export enum SavedConfigContextType {
  BOARD = 'BOARD',
  DESK_TICKET = 'DESK_TICKET',
}

// @ts-ignore TS1294
export enum SavedConfigVisibility {
  PRIVATE = 'PRIVATE',
  PUBLIC = 'PUBLIC',
}

// @ts-ignore TS1294
export enum SavedConfigEntityName {
  TICKET = 'TICKET',
  FORM_ENTITY_VALUE = 'FORM_ENTITY_VALUE',
}

// Who a saved-view share grant targets. USER shares with an individual; CHANNEL shares
// with every current & future member of a channel. USER_GROUP slot reserved.
// @ts-ignore TS1294
export enum ViewAccessEntityType {
  USER = 'USER',
  CHANNEL = 'CHANNEL',
}

// @ts-ignore TS1294
export enum CollectionRole {
  OWNER = 'OWNER',
  EDITOR = 'EDITOR',
  VIEWER = 'VIEWER',
}

// @ts-ignore TS1294
export enum TagMethod {
  MANUAL = 'MANUAL',
  LLM = 'LLM',
  AUTOMATED = 'AUTOMATED',
}

export const EntityUserAccess = {
  VIEW: 'VIEW',
  EDIT: 'EDIT',
  ADMIN: 'ADMIN',
  REVOKED: 'REVOKED',
} as const;

export type EntityUserAccess = typeof EntityUserAccess[keyof typeof EntityUserAccess];

// @ts-ignore TS1294
export enum QueryVisualizationType {
  KPI = 'KPI',
  BAR_CHART = 'BAR_CHART',
  PIE_CHART = 'PIE_CHART',
  DONUT_CHART = 'DONUT_CHART',
  LINE_CHART = 'LINE_CHART',
  FUNNEL = 'FUNNEL',
  HEATMAP = 'HEATMAP',
  DATA_TABLE = 'DATA_TABLE',
  AREA_CHART = 'AREA_CHART',
  KPI_COMPARE = 'KPI_COMPARE',
  SCATTER_CHART = 'SCATTER_CHART',
}
