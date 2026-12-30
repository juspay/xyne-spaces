import { apiInstance } from './apiClient';

const BASE = '/call-audit';
const deskPath = (deskId: string): string => `${BASE}/desks/${encodeURIComponent(deskId)}`;
const auditPath = (auditId: string): string => `${BASE}/audits/${encodeURIComponent(auditId)}`;
const RECORDINGS = `${BASE}/recordings`;
const recordingPath = (recordingId: string): string =>
  `${RECORDINGS}/${encodeURIComponent(recordingId)}`;
const ruleBookPath = (ruleBookId: string): string =>
  `${BASE}/rule-books/${encodeURIComponent(ruleBookId)}`;

/** The calls between two ISO times, or the newest ones of each agent. */
export type CallRange = { from: string; to: string } | { maxPerAgent: number };

export const CALL_AUDIT_QUERY_KEYS = {
  desks: ['call-audit-desks'] as const,
  deskAgents: (deskId: string) => ['call-audit-desk-agents', deskId] as const,
  deskCalls: (deskId: string, agentIds: string[], range: CallRange) =>
    ['call-audit-desk-calls', deskId, agentIds, range] as const,
  recordings: ['call-audit-recordings'] as const,
  recordingFile: (recordingId: string) => ['call-audit-recording-file', recordingId] as const,
  /** Of a desk, or null for those of the user's uploads. */
  audits: (deskId: string | null) => ['call-audit-audits', deskId] as const,
  audit: (auditId: string) => ['call-audit-audit', auditId] as const,
  /** By status too: what was found is there once the call has been checked. */
  auditedCall: (auditId: string, { id, status }: Pick<AuditedCall, 'id' | 'status'>) =>
    ['call-audit-audited-call', auditId, id, status] as const,
  ruleBooks: ['call-audit-rule-books'] as const,
  ruleBook: (ruleBookId: string) => ['call-audit-rule-book', ruleBookId] as const,
};

export interface AuditDesk {
  id: string;
  name: string;
}

export interface AuditCall {
  id: string;
  /** A user id, or UNMATCHED_AGENT. */
  agentId: string;
  /** The agent as the telephony provider names them. */
  providerAgent: string | null;
  customerNumber: string | null;
  startedAt: string;
  /** HH:MM:SS */
  duration: string | null;
}

export interface AuditCalls {
  /** Answered calls with a recording, newest first. */
  calls: AuditCall[];
  /** Calls passed over: missed, or without a recording. */
  skipped: number;
  /** There are more calls than one run takes; these are the newest. */
  hasMore: boolean;
}

/** A recording the user uploaded, to be audited like a desk's calls. Nobody else can play or delete it. */
export interface UploadedRecording {
  id: string;
  fileName: string;
  /** What the file is, by its name: what a player is told. */
  contentType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface ListedRecording extends UploadedRecording {
  /** The audits that took it, without those that could not check it. */
  auditCount: number;
}

/** What can be uploaded: the extensions a file's name may have, and its largest size. */
export interface UploadLimits {
  extensions: string[];
  maxBytes: number;
}

export interface RecordingsPage {
  /** Those that still have their file, newest first. */
  recordings: ListedRecording[];
  /** Where the next page starts; null on the last one. */
  nextCursor: string | null;
  accepts: UploadLimits;
}

export interface StartedAudit {
  /** Calls or recordings being audited. */
  started: number;
  /** Those that can't be audited any more. */
  skipped: number;
  /** The workflow run that audits them: the id of the audit. */
  runId: string;
}

/** One press of "Run audit", and how far it is. */
export interface Audit {
  /** The workflow run that checks its calls. */
  id: string;
  /** Null for an audit of the user's uploads. */
  deskId: string | null;
  /** Of the rule book it checks against; more than one when the workflow uses several. */
  ruleBookNames: string[];
  /** A user id. */
  requestedBy: string;
  createdAt: string;
  /** `failed`: its workflow run ended before it checked a call. */
  status: 'running' | 'done' | 'failed';
  callCount: number;
  /** Of its calls: those checked, those that could not be, and those that broke a rule. */
  checkedCount: number;
  failedCount: number;
  brokenCount: number;
}

export interface AuditsPage {
  /** Newest first. */
  audits: Audit[];
  /** Where the next page starts; null on the last one. */
  nextCursor: string | null;
}

/** One call of an audit: a desk call, or an uploaded recording. */
export interface AuditedCall {
  id: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  /** Why it could not be checked. */
  error: string | null;
  /** The desk call. Null for an uploaded recording, and when the call is not on the audit's desk any more. */
  call: AuditCall | null;
  /** The uploaded recording, when it is one. `deleted`: its file was removed, so it can't be played. */
  recording: (UploadedRecording & { deleted: boolean }) | null;
}

export interface AuditedCallSummary extends AuditedCall {
  /** Names of the rules it broke. */
  brokenRules: string[];
  /** Rules the audit gave no answer for. */
  uncheckedCount: number;
}

export interface AuditResults {
  audit: Audit;
  /** In the order they were picked. */
  calls: AuditedCallSummary[];
}

/** Where in the call a rule was broken, in seconds from its start. */
export interface AuditMoment {
  startSeconds: number;
  endSeconds: number;
  /** Null for a silence, or when it isn't known who speaks. */
  speaker: 'agent' | 'customer' | null;
  /** What was said; null when no words are given. */
  quote: string | null;
}

/** A rule as a call was checked against it, and what was found. */
export interface CheckedRule {
  id: string;
  name: string;
  content: string;
  /** `unchecked`: the audit gave no answer for it. */
  result: 'broken' | 'not_broken' | 'unchecked';
  /** That it was broken, 0 to 1; null when it was not. */
  probability: number | null;
  moments: AuditMoment[];
}

export interface AuditedCallDetails extends AuditedCall {
  /** Where the phone provider keeps a desk call's recording. An uploaded one is read with getRecordingFile. */
  recordingUrl: string | null;
  /** In the book's order. */
  rules: CheckedRule[];
}

export interface RuleBookSummary {
  id: string;
  name: string;
  description: string | null;
  updatedAt: string;
  ruleCount: number;
}

export interface RuleBook {
  id: string;
  name: string;
  description: string | null;
  /** Sent back with a save: it is refused when someone else saved the book in between. */
  updatedAt: string;
  rules: { id: string; name: string; content: string }[];
}

/** What a save sends: the whole book. A rule without an id is new. */
export interface RuleBookInput {
  name: string;
  description: string;
  rules: { id?: string; name: string; content: string }[];
}

/** The call desks the user manages. */
export async function listAuditDesks(): Promise<AuditDesk[]> {
  const res = await apiInstance.get<{ desks: AuditDesk[] }>(`${BASE}/desks`);
  return res.data.desks;
}

/** Who took calls on the desk lately: user ids, and UNMATCHED_AGENT. */
export async function listAuditAgents(deskId: string): Promise<string[]> {
  const res = await apiInstance.get<{ agentIds: string[] }>(`${deskPath(deskId)}/agents`);
  return res.data.agentIds;
}

export async function listAuditCalls(
  deskId: string,
  agentIds: string[],
  range: CallRange,
): Promise<AuditCalls> {
  const res = await apiInstance.get<AuditCalls>(`${deskPath(deskId)}/calls`, {
    params: { agentIds: agentIds.join(','), ...range },
  });
  return res.data;
}

/** A page of the user's uploads. `cursor` is the `nextCursor` of the page before. */
export async function listRecordings(cursor: string | null): Promise<RecordingsPage> {
  const res = await apiInstance.get<RecordingsPage>(RECORDINGS, {
    params: cursor ? { cursor } : {},
  });
  return res.data;
}

/** Uploads one recording. `onProgress` gets how much of it is sent, 0 to 1. */
export async function uploadRecording(
  file: File,
  { onProgress, signal }: { onProgress: (sent: number) => void; signal: AbortSignal },
): Promise<UploadedRecording> {
  const body = new FormData();
  body.append('file', file);
  const res = await apiInstance.post<{ recording: UploadedRecording }>(RECORDINGS, body, {
    signal,
    onUploadProgress: ({ loaded, total }) => onProgress(total ? Math.min(loaded / total, 1) : 0),
  });
  return res.data.recording;
}

/** Removes the recording's file. The results of its audits stay. */
export async function deleteRecording(recordingId: string): Promise<void> {
  await apiInstance.delete(recordingPath(recordingId));
}

/** An uploaded recording's file, to play. */
export async function getRecordingFile(recordingId: string): Promise<Blob> {
  const res = await apiInstance.get<Blob>(`${recordingPath(recordingId)}/file`, {
    responseType: 'blob',
  });
  return res.data;
}

/** Audits calls of the desk against the rule book. The results come later (getAudit). */
export async function runDeskAudit(
  deskId: string,
  input: { ruleBookId: string; callIds: string[] },
): Promise<StartedAudit> {
  const res = await apiInstance.post<StartedAudit>(`${deskPath(deskId)}/audits`, input);
  return res.data;
}

/** The same for recordings the user uploaded. */
export async function runRecordingsAudit(input: {
  ruleBookId: string;
  recordingIds: string[];
}): Promise<StartedAudit> {
  const res = await apiInstance.post<StartedAudit>(`${RECORDINGS}/audits`, input);
  return res.data;
}

/**
 * A page of the desk's audits, or for null, of those the user ran on their uploads. `cursor` is the
 * `nextCursor` of the page before.
 */
export async function listAudits(
  deskId: string | null,
  cursor: string | null,
): Promise<AuditsPage> {
  const base = deskId === null ? RECORDINGS : deskPath(deskId);
  const res = await apiInstance.get<AuditsPage>(`${base}/audits`, {
    params: cursor ? { cursor } : {},
  });
  return res.data;
}

export async function getAudit(auditId: string): Promise<AuditResults> {
  const res = await apiInstance.get<AuditResults>(auditPath(auditId));
  return res.data;
}

export async function getAuditedCall(auditId: string, callId: string): Promise<AuditedCallDetails> {
  const res = await apiInstance.get<{ call: AuditedCallDetails }>(
    `${auditPath(auditId)}/calls/${encodeURIComponent(callId)}`,
  );
  return res.data.call;
}

export async function listRuleBooks(): Promise<RuleBookSummary[]> {
  const res = await apiInstance.get<{ ruleBooks: RuleBookSummary[] }>(`${BASE}/rule-books`);
  return res.data.ruleBooks;
}

export async function getRuleBook(ruleBookId: string): Promise<RuleBook> {
  const res = await apiInstance.get<{ ruleBook: RuleBook }>(ruleBookPath(ruleBookId));
  return res.data.ruleBook;
}

export async function createRuleBook(input: RuleBookInput): Promise<RuleBook> {
  const res = await apiInstance.post<{ ruleBook: RuleBook }>(`${BASE}/rule-books`, input);
  return res.data.ruleBook;
}

/** Saves over `book`, as it was when it was opened. */
export async function updateRuleBook(book: RuleBook, input: RuleBookInput): Promise<RuleBook> {
  const res = await apiInstance.put<{ ruleBook: RuleBook }>(ruleBookPath(book.id), {
    ...input,
    updatedAt: book.updatedAt,
  });
  return res.data.ruleBook;
}

export async function deleteRuleBook(ruleBookId: string): Promise<void> {
  await apiInstance.delete(ruleBookPath(ruleBookId));
}
