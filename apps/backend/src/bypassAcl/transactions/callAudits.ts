import type { Prisma } from '@prisma/client';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import type { DbCallAudit } from '@/database/db';
import type { RuleBookWithRules } from '@/services/callAudit/ruleBooks';
import type { RuleFinding } from '@/services/callAudit/types';
import { transaction } from '../base';

/** An audit with its results in the rule book's order, and the moments of each in call order. */
export const withResults = {
  results: { orderBy: { position: 'asc' }, include: { moments: { orderBy: { startSeconds: 'asc' } } } },
} satisfies Prisma.CallAuditInclude;
export type CallAuditWithResults = DbCallAudit<{ include: typeof withResults }>;

/** What a step asks for: how to check its calls, and the run that waits for them. */
export type NewCallAudits = Pick<DbCallAudit, 'workspaceId' | 'method' | 'agentSide' | 'workflowExecutionId' | 'workflowStepName'>;
/** One of its calls: a desk call, or a recording given as a file. */
export type CallToAudit = { callId: string } | { recordingKey: string };

/**
 * Creates one audit per call, each with a copy of the book's rules, so a later edit of the book doesn't
 * change it. All or none, so a step that runs again never finds half of them. Returns their ids.
 */
export function createCallAuditsTx(asked: NewCallAudits, calls: readonly CallToAudit[], book: RuleBookWithRules): Promise<string[]> {
  const { workspaceId, workflowExecutionId, workflowStepName } = asked;
  return transaction(
    ['CallAudit', 'CallAuditResult'],
    'createCallAudits: the audits of a step and the rules they check must be created together',
    db,
    async (tx) => {
      await tx.callAudit.createMany({ data: calls.map((call, position) => ({ ...asked, ...call, ruleBookId: book.id, position })) });
      const audits = await tx.callAudit.findMany({
        where: { workflowExecutionId, workflowStepName },
        select: { id: true },
        orderBy: { position: 'asc' },
      });
      await tx.callAuditResult.createMany({
        data: audits.flatMap(({ id: auditId }) =>
          book.rules.map(({ id, name, content, part, checkedIn, voice, position }) => ({
            workspaceId,
            auditId,
            ruleId: id,
            ruleName: name,
            ruleContent: content,
            rulePart: part,
            ruleCheckedIn: checkedIn,
            ruleVoice: voice,
            position,
          })),
        ),
      });
      return audits.map(({ id }) => id);
    },
    { timeout: 30_000 },
  );
}

/** A finding as it is stored: its quotes sealed. */
export type StoredFinding = Omit<RuleFinding, 'moments'> & {
  moments: (Omit<RuleFinding['moments'][number], 'quote'> & { quote: string | UnreadableString | null })[];
};

/** Saves what was found and finishes the audit. Nothing is written when it has finished already. */
export function finishCallAuditTx(audit: { id: string; workspaceId: string }, findings: StoredFinding[]): Promise<void> {
  const { id: auditId, workspaceId } = audit;
  return transaction(['CallAudit', 'CallAuditResult', 'CallAuditMoment'], 'finishCallAudit: the results and the audit\'s status must be saved together', db, async (tx) => {
    const { count } = await tx.callAudit.updateMany({
      where: { id: auditId, status: { in: ['pending', 'running'] } },
      data: { status: 'done', error: null, finishedAt: new Date() },
    });
    if (count === 0) return;
    const rows = await tx.callAuditResult.findMany({ where: { auditId }, select: { id: true, ruleId: true } });
    const rowOf = new Map(rows.map((row) => [row.ruleId, row.id]));
    for (const { ruleId, result, probability, moments } of findings) {
      const resultId = rowOf.get(ruleId);
      if (!resultId) continue;
      await tx.callAuditResult.update({ where: { id: resultId }, data: { result, probability } });
      if (moments.length > 0) {
        await tx.callAuditMoment.createMany({ data: moments.map((moment) => ({ ...moment, workspaceId, resultId })) });
      }
    }
  });
}
