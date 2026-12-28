import { AccessType, CALL_AUDIT_LIMITS } from '@xyne/shared';
import { api, type FieldFacts, type RouteBody } from '@xyne/spec';
import { createRuleBookTx, saveRuleBookTx, withRules, type RuleBookInput, type RuleBookWithRules } from '@/bypassAcl/transactions/callAuditController';
import { db } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

// ─── Call audit: rule books (/call-audit/rule-books), shared by the whole workspace ─────────

const supportAdmin = { checks: { support: resourceAccess('SUPPORT', AccessType.ADMIN) } };

const ruleBookNotFound = () => new ContractError(404, { error: 'Rule book not found' });

function signedIn(user: AuthenticatedUser | undefined): { userId: string; workspaceId: string } {
  if (!user?.id || !user.workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
  return { userId: user.id, workspaceId: user.workspaceId };
}

/**
 * The book as sent, once every rule's content is there and not too long. It is sealed, so it is
 * checked on facts, filed per rule (`rules[0].content`): a rule without facts has no content.
 */
function checkedRuleBook(body: RouteBody<typeof api.callAudit.ruleBookCreate>, facts: Record<string, FieldFacts | undefined> = {}): RuleBookInput {
  body.rules.forEach((_rule, index) => {
    const content = facts[`rules[${index}].content`];
    if (!content || content.textIsEmpty) {
      throw new ContractError(400, { error: `Rule ${index + 1} has no text` });
    }
    if ((content.rawLength ?? 0) > CALL_AUDIT_LIMITS.ruleContent) {
      throw new ContractError(400, { error: `The text of rule ${index + 1} must be ${CALL_AUDIT_LIMITS.ruleContent} characters or less` });
    }
  });
  return { name: body.name, description: body.description || null, rules: body.rules };
}

const toRuleBook = ({ id, name, description, updatedAt, rules }: RuleBookWithRules) => ({
  id,
  name,
  description,
  updatedAt,
  rules: rules.map((rule) => ({ id: rule.id, name: rule.name, content: rule.content })),
});

export const listRuleBooks = controller(api.callAudit.ruleBooks, supportAdmin, async ({ user }) => {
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
  const book = await createRuleBookTx(caller, checkedRuleBook(body, derived?.fields));
  logger.info('[CallAudit] Rule book created', { ruleBookId: book.id, rules: book.rules.length, userId: caller.userId });
  reply.status(201);
  return { ruleBook: toRuleBook(book) };
});

export const updateRuleBook = controller(api.callAudit.ruleBookUpdate, supportAdmin, async ({ user, params, body, derived }) => {
  const { userId, workspaceId } = signedIn(user);
  const { ruleBookId } = params;
  const input = checkedRuleBook(body, derived?.fields);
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
