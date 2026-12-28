import type { Prisma } from '@prisma/client';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import type { DbCallAuditRuleBook, DbTx } from '@/database/db';
import { transaction } from '../base';

/** A rule book with its rules in the book's order. */
export const withRules = { rules: { orderBy: { position: 'asc' } } } satisfies Prisma.CallAuditRuleBookInclude;
export type RuleBookWithRules = DbCallAuditRuleBook<{ include: typeof withRules }>;

/** A book as a save sends it: its details and the whole rule list, in order. */
export type RuleBookInput = {
  name: string;
  description: string | null;
  rules: { id?: string; name: string; content: UnreadableString }[];
};

/** Writes the book's rule list. A rule already in the book keeps its id and creation date. */
async function writeRules(
  tx: DbTx,
  book: { workspaceId: string; ruleBookId: string },
  rules: RuleBookInput['rules'],
  stored: { id: string; createdAt: Date }[],
): Promise<void> {
  const unused = new Map(stored.map((rule) => [rule.id, rule]));
  await tx.callAuditRule.createMany({
    data: rules.map(({ id, name, content }, position) => {
      const same = id ? unused.get(id) : undefined;
      if (same) unused.delete(same.id);
      return { ...same, ...book, name, content, position };
    }),
  });
}

export function createRuleBookTx(owner: { userId: string; workspaceId: string }, input: RuleBookInput): Promise<RuleBookWithRules> {
  return transaction(['CallAuditRuleBook', 'CallAuditRule'], 'createRuleBook: a rule book and its rules must be created together', db, async (tx) => {
    const { workspaceId, userId } = owner;
    const { id } = await tx.callAuditRuleBook.create({
      data: { workspaceId, createdBy: userId, name: input.name, description: input.description },
      select: { id: true },
    });
    await writeRules(tx, { workspaceId, ruleBookId: id }, input.rules, []);
    return tx.callAuditRuleBook.findUniqueOrThrow({ where: { id }, include: withRules });
  });
}

/**
 * Replaces a book's details and its whole rule list. `openedAt` is the `updatedAt` the caller
 * opened the book with: when the book was saved or deleted since, nothing is written and the
 * answer is null.
 */
export async function saveRuleBookTx(
  book: { workspaceId: string; ruleBookId: string; openedAt: Date },
  input: RuleBookInput,
): Promise<RuleBookWithRules | null> {
  const { workspaceId, ruleBookId, openedAt } = book;
  try {
    return await transaction(['CallAuditRuleBook', 'CallAuditRule'], 'saveRuleBook: the version check, the book and its rules must commit together', db, async (tx) => {
      const { count } = await tx.callAuditRuleBook.updateMany({
        where: { id: ruleBookId, workspaceId, archivedAt: null, updatedAt: openedAt },
        data: { name: input.name, description: input.description },
      });
      if (count === 0) return null;
      const stored = await tx.callAuditRule.findMany({ where: { ruleBookId }, select: { id: true, createdAt: true } });
      await tx.callAuditRule.deleteMany({ where: { ruleBookId } });
      await writeRules(tx, { workspaceId, ruleBookId }, input.rules, stored);
      return tx.callAuditRuleBook.findUniqueOrThrow({ where: { id: ruleBookId }, include: withRules });
    }, { isolationLevel: 'RepeatableRead' });
  } catch (error) {
    // Prisma looks for the version first and then updates by id, so two saves at the same moment can
    // both find it. At this isolation level Postgres refuses the later one: a write conflict (P2034).
    if ((error as { code?: string } | null)?.code === 'P2034') return null;
    throw error;
  }
}
