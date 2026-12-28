import type { Readable } from 'node:stream';
import type { CallAuditRecording, CallAuditRun } from '@prisma/client';
import { AccessType, CALL_AUDIT_LIMITS, ChannelType } from '@xyne/shared';
import { api, type FieldFacts, type RouteBody } from '@xyne/spec';
import type { RequestHandler } from 'express';
import { authorizeAppDeskManager } from '@/api/integrations/app-desk.controller';
import { db } from '@/database/client';
import { ContractError, controller, file, type AccessCheck } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { callRecordingUpload } from '@/middleware/upload';
import { findAudit, findAuditCall, findDeskAudits } from '@/services/callAudit/auditResults';
import { startDeskAudit } from '@/services/callAudit/deskAudits';
import { findDeskAgentIds, findDeskCalls, type Desk } from '@/services/callAudit/deskCalls';
import {
  UPLOAD_LIMITS,
  addRecording,
  deleteRecording,
  discardStoredRecording,
  findDeskRecordings,
  openRecording,
  recordingType,
  uploadedName,
} from '@/services/callAudit/recordings';
import { createRuleBookTx, saveRuleBookTx, withRules, type RuleBookInput, type RuleBookWithRules } from '@/services/callAudit/ruleBooks';
import { sortRules } from '@/services/callAudit/sortRules';
import type { AuthenticatedUser } from '@/types/express';
import { listManagedDesks } from '@/utils/channelMembership';
import { logger } from '@/utils/logger';
import { setSafeDownloadHeaders } from '@/utils/safeAttachmentDownload';

function signedIn(user: AuthenticatedUser | undefined): { userId: string; workspaceId: string } {
  if (!user?.id || !user.workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
  return { userId: user.id, workspaceId: user.workspaceId };
}

function managedCallDesks(user: AuthenticatedUser | undefined) {
  const { userId, workspaceId } = signedIn(user);
  return listManagedDesks(userId, workspaceId, ChannelType.CALL);
}

// ─── Call audit: a desk's recorded calls (/call-audit/desks), for whoever manages the desk ──

/** The call desk, when the caller manages it. */
async function managedCallDesk(channelId: string, user: AuthenticatedUser | undefined): Promise<Desk> {
  const { userId, workspaceId } = signedIn(user);
  const desk = await authorizeAppDeskManager(channelId, userId, workspaceId);
  if (desk.type !== ChannelType.CALL) throw new ContractError(400, { error: 'Not a call desk' });
  return { workspaceId, channelId: desk.id };
}

/** The call desk in the path, when the caller manages it. */
const callDesk: AccessCheck<Desk> = ({ user, params }) => managedCallDesk((params as { channelId: string }).channelId, user);

export const listAuditDesks = controller(api.callAudit.desks, async ({ user }) => ({ desks: await managedCallDesks(user) }));

export const listAuditAgents = controller(api.callAudit.deskAgents, { checks: { desk: callDesk } }, async ({ access }) => ({
  agentIds: await findDeskAgentIds(access.desk),
}));

export const listAuditCalls = controller(api.callAudit.deskCalls, { checks: { desk: callDesk } }, async ({ access, query }) => {
  const { agentIds, last, unit } = query;
  return findDeskCalls(access.desk, [...new Set(agentIds.split(','))], { last, unit });
});

const ruleBookNotFound = () => new ContractError(404, { error: 'Rule book not found' });

export const runDeskAudit = controller(api.callAudit.deskAudit, { checks: { desk: callDesk } }, async ({ access, user, body }, reply) => {
  const { userId, workspaceId } = signedIn(user);
  const { ruleBookId, callIds, recordingIds } = body;
  const books = await db.callAuditRuleBook.count({ where: { id: ruleBookId, workspaceId, archivedAt: null } });
  if (books === 0) throw ruleBookNotFound();

  const { started, skipped, runId } = await startDeskAudit(access.desk, { callIds, recordingIds, ruleBookId, requestedBy: userId });
  if (started === 0) {
    throw new ContractError(409, { error: `These ${callIds.length > 0 ? 'calls' : 'recordings'} can no longer be audited` });
  }
  if (!runId) {
    throw new ContractError(409, { error: 'No workflow audits this desk. Turn on one that starts with "When an audit is run"' });
  }
  logger.info('[CallAudit] Audit started', { deskId: access.desk.channelId, ruleBookId, runId, started, skipped, userId });
  reply.status(202);
  return { started, skipped, runId };
});

// ─── Call audit: recordings uploaded for a desk, for whoever manages it ─────────────────────
// (/call-audit/desks/:channelId/recordings to list and add, /call-audit/recordings/:recordingId for one)

/**
 * The upload step of `recordingUpload`. A typed route reads its upload before its access checks, so
 * who may upload is decided here first: nothing is read or stored for anyone but the desk's managers.
 */
const uploadToManagedDesk: RequestHandler = (req, res, next) => {
  managedCallDesk(String(req.params['channelId']), req.user)
    .then(() => callRecordingUpload(req, res, next))
    .catch((error: unknown) => {
      if (error instanceof ContractError) res.status(error.status).json(error.body);
      else next(error);
    });
};

/** The uploaded recording in the path, when the caller manages its desk. */
const managedRecording: AccessCheck<CallAuditRecording> = async ({ user, params }) => {
  const { userId, workspaceId } = signedIn(user);
  const recording = await db.callAuditRecording.findFirst({ where: { id: (params as { recordingId: string }).recordingId, workspaceId } });
  if (!recording) throw new ContractError(404, { error: 'Recording not found' });
  await authorizeAppDeskManager(recording.deskId, userId, workspaceId);
  return recording;
};

export const listAuditRecordings = controller(api.callAudit.deskRecordings, { checks: { desk: callDesk } }, async ({ access, query }) => ({
  ...(await findDeskRecordings(access.desk, query.cursor)),
  accepts: UPLOAD_LIMITS,
}));

export const uploadAuditRecording = controller(
  api.callAudit.recordingUpload,
  { checks: { desk: callDesk }, upload: uploadToManagedDesk },
  async ({ access, user, files }, reply) => {
    const { userId } = signedIn(user);
    // A file that is no recording was passed over by the upload step.
    const stored = files?.[0];
    if (!stored) throw new ContractError(400, { error: `Upload a recording: a ${UPLOAD_LIMITS.extensions.join(', ')} file` });
    try {
      if (stored.size === 0) throw new ContractError(400, { error: 'This file is empty' });
      const recording = await addRecording(access.desk, {
        fileName: uploadedName(stored.originalname),
        storageKey: stored.path,
        sizeBytes: stored.size,
        uploadedBy: userId,
      });
      logger.info('[CallAudit] Recording uploaded', { deskId: access.desk.channelId, recordingId: recording.id, bytes: stored.size, userId });
      reply.status(201);
      return { recording };
    } catch (error) {
      await discardStoredRecording(stored.path);
      throw error;
    }
  },
);

export const deleteAuditRecording = controller(api.callAudit.recordingDelete, { checks: { recording: managedRecording } }, async ({ access, user }) => {
  const { recording } = access;
  if (recording.deletedAt) throw new ContractError(404, { error: 'Recording not found' });
  await deleteRecording(recording);
  logger.info('[CallAudit] Recording deleted', { deskId: recording.deskId, recordingId: recording.id, userId: signedIn(user).userId });
  return { success: true };
});

export const getAuditRecordingFile = controller(api.callAudit.recordingFile, { checks: { recording: managedRecording } }, async ({ access }, reply) => {
  const { recording } = access;
  const opened = await openRecording(recording);
  if (!opened) throw new ContractError(404, { error: 'This recording was deleted' });
  setSafeDownloadHeaders(reply, { mimetype: recordingType(recording), filename: recording.fileName });
  // A private recording: no cache on the way keeps it.
  reply.header('Cache-Control', 'private, no-store');
  if (opened.size !== undefined) reply.header('Content-Length', String(opened.size));
  return file(opened.stream as Readable);
});

// ─── Call audit: results (/call-audit/audits), for whoever manages the audit's desk ─────────

/** The audit in the path, when the caller manages its desk. */
const managedAudit: AccessCheck<CallAuditRun> = async ({ user, params }) => {
  const { userId, workspaceId } = signedIn(user);
  const audit = await db.callAuditRun.findFirst({ where: { id: (params as { runId: string }).runId, workspaceId } });
  if (!audit) throw new ContractError(404, { error: 'Audit not found' });
  await authorizeAppDeskManager(audit.deskId, userId, workspaceId);
  return audit;
};

export const listDeskAudits = controller(api.callAudit.deskAudits, { checks: { desk: callDesk } }, async ({ access, query }) =>
  findDeskAudits(access.desk, query.cursor),
);

export const getAudit = controller(api.callAudit.audit, { checks: { audit: managedAudit } }, async ({ access }) => findAudit(access.audit));

export const getAuditCall = controller(api.callAudit.auditCall, { checks: { audit: managedAudit } }, async ({ access, params }) => {
  const call = await findAuditCall(access.audit, params.callAuditId);
  if (!call) throw new ContractError(404, { error: 'Call not found' });
  return { call };
});

// ─── Call audit: rule books (/call-audit/rule-books), shared by the whole workspace ─────────

const isSupportAdmin = resourceAccess('SUPPORT', AccessType.ADMIN);
const supportAdmin = { checks: { support: isSupportAdmin } };

/** Whoever can run an audit has to pick a rule book: the managers of a call desk, and Support admins. */
const runsAudits: AccessCheck<void> = async (input) => {
  const desks = await managedCallDesks(input.user);
  if (desks.length === 0) await isSupportAdmin(input);
};

/**
 * The book as sent, once every rule's content is there and not too long. It is sealed, so it is
 * checked on facts, filed per rule (`rules[0].content`): a rule without facts has no content.
 */
async function checkedRuleBook(
  body: RouteBody<typeof api.callAudit.ruleBookCreate>,
  facts: Record<string, FieldFacts | undefined> = {},
  workspaceId: string,
): Promise<RuleBookInput> {
  body.rules.forEach((_rule, index) => {
    const content = facts[`rules[${index}].content`];
    if (!content || content.textIsEmpty) {
      throw new ContractError(400, { error: `Rule ${index + 1} has no text` });
    }
    if ((content.rawLength ?? 0) > CALL_AUDIT_LIMITS.ruleContent) {
      throw new ContractError(400, { error: `The text of rule ${index + 1} must be ${CALL_AUDIT_LIMITS.ruleContent} characters or less` });
    }
  });
  return { name: body.name, description: body.description || null, rules: await sortRules(body.rules, workspaceId) };
}

const toRuleBook = ({ id, name, description, updatedAt, rules }: RuleBookWithRules) => ({
  id,
  name,
  description,
  updatedAt,
  rules: rules.map((rule) => ({ id: rule.id, name: rule.name, content: rule.content })),
});

export const listRuleBooks = controller(api.callAudit.ruleBooks, { checks: { audits: runsAudits } }, async ({ user }) => {
  const { workspaceId } = signedIn(user);
  const books = await db.callAuditRuleBook.findMany({
    where: { workspaceId, archivedAt: null },
    select: { id: true, name: true, description: true, updatedAt: true, _count: { select: { rules: true } } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return { ruleBooks: books.map(({ _count, ...book }) => ({ ...book, ruleCount: _count.rules })) };
});

export const getRuleBook = controller(api.callAudit.ruleBook, supportAdmin, async ({ user, params }) => {
  const { workspaceId } = signedIn(user);
  const book = await db.callAuditRuleBook.findFirst({
    where: { id: params.ruleBookId, workspaceId, archivedAt: null },
    include: withRules,
  });
  if (!book) throw ruleBookNotFound();
  return { ruleBook: toRuleBook(book) };
});

export const createRuleBook = controller(api.callAudit.ruleBookCreate, supportAdmin, async ({ user, body, derived }, reply) => {
  const caller = signedIn(user);
  const book = await createRuleBookTx(caller, await checkedRuleBook(body, derived?.fields, caller.workspaceId));
  logger.info('[CallAudit] Rule book created', { ruleBookId: book.id, rules: book.rules.length, userId: caller.userId });
  reply.status(201);
  return { ruleBook: toRuleBook(book) };
});

export const updateRuleBook = controller(api.callAudit.ruleBookUpdate, supportAdmin, async ({ user, params, body, derived }) => {
  const { userId, workspaceId } = signedIn(user);
  const { ruleBookId } = params;
  const input = await checkedRuleBook(body, derived?.fields, workspaceId);
  const book = await saveRuleBookTx({ workspaceId, ruleBookId, openedAt: new Date(body.updatedAt) }, input);
  if (!book) {
    const exists = await db.callAuditRuleBook.count({ where: { id: ruleBookId, workspaceId, archivedAt: null } });
    if (exists === 0) throw ruleBookNotFound();
    throw new ContractError(409, { error: 'Someone else saved this rule book after you opened it', code: 'RULE_BOOK_CHANGED' });
  }
  logger.info('[CallAudit] Rule book saved', { ruleBookId, rules: book.rules.length, userId });
  return { ruleBook: toRuleBook(book) };
});

export const deleteRuleBook = controller(api.callAudit.ruleBookDelete, supportAdmin, async ({ user, params }) => {
  const { userId, workspaceId } = signedIn(user);
  const { ruleBookId } = params;
  const { count } = await db.callAuditRuleBook.updateMany({
    where: { id: ruleBookId, workspaceId, archivedAt: null },
    data: { archivedAt: new Date() },
  });
  if (count === 0) throw ruleBookNotFound();
  logger.info('[CallAudit] Rule book deleted', { ruleBookId, userId });
  return { success: true };
});
