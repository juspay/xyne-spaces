/**
 * Rows from before run data and credentials were stored encrypted, brought to the form new rows
 * have, one workspace at a time (the maintenance routes, api/workflows-v2/settings.controller.ts).
 *
 * A credential's secret is sealed with the hosts it may be sent to (sealedCredential.ts): the ones
 * it already has, else those its workflows' steps send it to today (credentialHosts.ts
 * hostsInUse), so nothing that works now stops; one no step sends gets none and goes nowhere until
 * someone names its hosts.
 *
 * Nothing here has a rule of its own: a credential goes through `credentialDataToStore` and a
 * run's `context` and its steps' `data` through `sealRunJson`, the same calls a save makes, so a
 * backfilled row is what the row would be had it been written today. (A run's `output` is built
 * from values that are sealed already, so an old plain one is sealed here by the same rule.) Both leave a row that is
 * already in that form as it is, so a backfill can be run again.
 */
import type { AuthSpecificValues, CredentialAuthType } from '@xyne/workflow-sdk';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { WORKFLOWS_TYPE } from '../constants';
import { hostsInUse } from '../credentialHosts';
import {
  CredentialSecretNeededError,
  credentialDataToStore,
  isOldForm,
  storedCredentialValues,
} from './sealedCredential';
import { sealRunJson } from './storedRunJson';

export interface BackfillResult {
  scanned: number;
  changed: number;
  skipped: number;
  failed: number;
  next: string | null;
}

/** A run a worker may be writing now: its rows are left for a later call. */
const ACTIVE = new Set(['NEW', 'PENDING', 'QUEUED', 'SCHEDULED', 'RUNNING']);
const DEFAULT_RUNS = 100;
const MAX_RUNS = 500;

/** A run's `output`, sealed as its context is when it is JSON; any other text is left as it is. */
async function sealedIfJson(text: string | null, workspaceId: string): Promise<string | null> {
  if (!text || (text[0] !== '{' && text[0] !== '[')) return text;
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  return sealRunJson(text, workspaceId);
}

/** Every credential of `workspaceId`, whatever its status: each secret field as workspace ciphertext, sealed with its hosts. */
export async function backfillCredentials(workspaceId: string): Promise<BackfillResult> {
  const result: BackfillResult = { scanned: 0, changed: 0, skipped: 0, failed: 0, next: null };
  const rows = await db.workflowCredential.findMany({
    where: { workspaceId },
    select: {
      id: true,
      name: true,
      authType: true,
      data: true,
      allowedHosts: true,
      updatedAt: true,
    },
  });
  const inUse = await hostsInUse(workspaceId);
  for (const row of rows) {
    result.scanned += 1;
    try {
      // A row in the old form gets the hosts its steps send it to; a sealed one keeps its own (a
      // stored secret is never given a host it does not have).
      const oldForm = isOldForm(row.data);
      const hosts =
        row.allowedHosts.length > 0 || !oldForm
          ? row.allowedHosts
          : [...(inUse.get(row.name) ?? [])];
      const data = await credentialDataToStore(
        row.authType as CredentialAuthType,
        storedCredentialValues(row.data) as AuthSpecificValues,
        workspaceId,
        hosts,
        // Read from the row, none typed: an old-form row's plain secrets are sealed, sealed ones kept.
        []
      );
      const sameHosts =
        hosts.length === row.allowedHosts.length &&
        hosts.every((host, index) => host === row.allowedHosts[index]);
      // Unchanged, or a type with no secret field (it has no new form: it stays as it was written).
      if ((data === row.data && sameHosts) || isOldForm(data)) {
        result.skipped += 1;
        continue;
      }
      // Only if nobody replaced its values meanwhile; the row's own time is kept (nothing about the credential changed).
      const { count } = await db.workflowCredential.updateMany({
        where: { id: row.id, workspaceId, data: row.data },
        data: { data, allowedHosts: hosts, updatedAt: row.updatedAt },
      });
      if (count === 1) result.changed += 1;
      else result.skipped += 1;
    } catch (error) {
      result.failed += 1;
      logger.error('[workflows] credential backfill failed for a row', {
        workspaceId,
        credential: row.name,
        // A secret stored before hosts were sealed with it cannot be given hosts: its owner enters it again.
        error:
          error instanceof CredentialSecretNeededError
            ? 'its secret was stored before hosts were sealed with it: enter the secret again'
            : error instanceof Error
              ? error.message
              : String(error),
      });
    }
  }
  return result;
}

/**
 * One page of `workspaceId`'s runs, oldest first, each with its steps. `after` is the id the last
 * page ended on. A run still going is skipped (its worker saves it in the new form anyway).
 */
export async function backfillRuns(
  workspaceId: string,
  page: { after?: string; limit?: number }
): Promise<BackfillResult> {
  const result: BackfillResult = { scanned: 0, changed: 0, skipped: 0, failed: 0, next: null };
  const take = Math.min(Math.max(page.limit ?? DEFAULT_RUNS, 1), MAX_RUNS);
  const runs = await db.workflowExecution.findMany({
    where: {
      workspaceId,
      workflowType: WORKFLOWS_TYPE,
      ...(page.after ? { id: { gt: page.after } } : {}),
    },
    orderBy: { id: 'asc' },
    take,
    select: { id: true, status: true, context: true, output: true, updatedAt: true },
  });
  for (const run of runs) {
    result.scanned += 1;
    if (ACTIVE.has(run.status.toUpperCase())) {
      result.skipped += 1;
      continue;
    }
    try {
      let changed = false;
      // The run's own row: only if it was not saved meanwhile; its time is kept (a run's duration is read from it).
      const [context, output] = [
        await sealRunJson(run.context, workspaceId),
        await sealedIfJson(run.output, workspaceId),
      ];
      if (context !== run.context || output !== run.output) {
        const { count } = await db.workflowExecution.updateMany({
          where: { id: run.id, workspaceId, updatedAt: run.updatedAt },
          data: { context, output, updatedAt: run.updatedAt },
        });
        changed = count === 1;
      }
      // The engine's state of the run (persistState): where a run that paused or finished keeps its context.
      const state = await db.workflowExecutionState.findUnique({
        where: { workflowExecutionId: run.id },
        select: { id: true, context: true, output: true },
      });
      if (state) {
        const [stateContext, stateOutput] = [
          await sealRunJson(state.context, workspaceId),
          await sealedIfJson(state.output, workspaceId),
        ];
        if (stateContext !== state.context || stateOutput !== state.output) {
          // Only if the engine did not save the run meanwhile (a paused run that was just resumed).
          const { count } = await db.workflowExecutionState.updateMany({
            where: { id: state.id, context: state.context },
            data: { context: stateContext, output: stateOutput },
          });
          changed = changed || count === 1;
        }
      }
      const steps = await db.workflowStep.findMany({
        where: { workflowExecutionId: run.id },
        select: { id: true, data: true, updatedAt: true },
      });
      for (const step of steps) {
        const data = await sealRunJson(step.data, workspaceId);
        if (data === step.data) continue;
        const { count } = await db.workflowStep.updateMany({
          where: { id: step.id, updatedAt: step.updatedAt },
          data: { data, updatedAt: step.updatedAt },
        });
        changed = changed || count === 1;
      }
      if (changed) result.changed += 1;
      else result.skipped += 1;
    } catch (error) {
      result.failed += 1;
      logger.error('[workflows] run backfill failed for a run', {
        workspaceId,
        executionId: run.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  result.next = runs.length === take ? runs[runs.length - 1]!.id : null;
  return result;
}
