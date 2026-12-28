import { createId } from '@paralleldrive/cuid2';
import type { Prisma } from '@prisma/client';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import type { DbCallAuditRuleBook } from '@/database/db';

// Saving rule books. A book and its rules are written together or not at all.

/** A rule book with its rules in the book's order. */
export const withRules = { rules: { orderBy: { position: 'asc' } } } satisfies Prisma.CallAuditRuleBookInclude;
export type RuleBookWithRules = DbCallAuditRuleBook<{ include: typeof withRules }>;

/** A book as a save sends it: its details and the whole rule list, in order. */
export type RuleBookInput = {
  name: string;
  description: string | null;
  rules: { id?: string; name: string; content: UnreadableString }[];
};

/** The rule list as rows of the book. A rule already in it keeps its id and creation date. */
function ruleRows(
  book: { workspaceId: string; ruleBookId: string },
  rules: RuleBookInput['rules'],
  stored: { id: string; createdAt: Date }[] = [],
) {
  const unused = new Map(stored.map((rule) => [rule.id, rule]));
  return rules.map(({ id, name, content }, position) => {
    const same = id ? unused.get(id) : undefined;
    if (same) unused.delete(same.id);
    return { ...same, ...book, name, content, position };
  });
}

export async function createRuleBookTx(
  { userId, workspaceId }: { userId: string; workspaceId: string },
  { rules, ...details }: RuleBookInput,
): Promise<RuleBookWithRules> {
  const id = createId();
  const [, , created] = await db.$transaction([
    db.callAuditRuleBook.create({ data: { ...details, id, workspaceId, createdBy: userId } }),
    db.callAuditRule.createMany({ data: ruleRows({ workspaceId, ruleBookId: id }, rules) }),
    db.callAuditRuleBook.findUniqueOrThrow({ where: { id }, include: withRules }),
  ]);
  return created;
}

/**
 * Replaces a book's details and its whole rule list. `openedAt` is the `updatedAt` the caller
 * opened the book with: when the book was saved or deleted since, nothing is written and the
 * answer is null.
 */
export async function saveRuleBookTx(
  { workspaceId, ruleBookId, openedAt }: { workspaceId: string; ruleBookId: string; openedAt: Date },
  { rules, ...details }: RuleBookInput,
): Promise<RuleBookWithRules | null> {
  const asOpened = { id: ruleBookId, workspaceId, archivedAt: null, updatedAt: openedAt };
  const findAsOpened = () =>
    db.callAuditRuleBook.findFirst({ where: asOpened, select: { rules: { select: { id: true, createdAt: true } } } });

  const opened = await findAsOpened();
  if (!opened) return null;
  try {
    const [, , , saved] = await db.$transaction(
      [
        // Throws, and so undoes the rest, when the book is no longer as it was opened.
        db.callAuditRuleBook.update({ where: asOpened, data: details }),
        db.callAuditRule.deleteMany({ where: { workspaceId, ruleBookId } }),
        db.callAuditRule.createMany({ data: ruleRows({ workspaceId, ruleBookId }, rules, opened.rules) }),
        db.callAuditRuleBook.findUniqueOrThrow({ where: { id: ruleBookId }, include: withRules }),
      ],
      // Prisma looks for the version first and then updates by id, so two saves at the same moment
      // can both find it. At this level Postgres refuses the later one. Keep more than one step
      // here: Prisma ignores the level for a list of one.
      { isolationLevel: 'RepeatableRead' },
    );
    return saved;
  } catch (error) {
    if (await findAsOpened()) throw error;
    return null; // Another save, or a delete, got in first.
  }
}
