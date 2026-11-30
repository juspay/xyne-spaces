import { Request, Response } from 'express';
import { z } from 'zod';
import {
  clawContext,
  formatIssues,
  requireDataSource,
  runEmitTool,
} from '@/api/dashboard/claw/claw.controller';
import { ContractError } from '@/framework/api';
import { executeQueryPlan } from '@/services/dynamicDashboard/queryEngine';

// Tool endpoints for the dashboard-ai Claw agent that are not on the typed
// framework yet: run-query answers rows (encrypted content), and drill-result
// moves with it. The schema reads and the other emit tools are typed routes
// (api/dashboard/claw/claw.controller.ts), whose helpers these use.

const MAX_EXPLORATION_ROWS = 50;

const runQueryBody = z.object({
  dataSourceId: z.string().min(1),
  queryPlan: z.record(z.string(), z.unknown()),
});

const emitBody = z.object({
  dataSourceId: z.string().min(1),
  draftId: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
});

/** A refusal (ContractError) answered as the typed routes answer it; anything else rethrown. */
function answerRefusal(res: Response, error: unknown): void {
  if (!(error instanceof ContractError)) throw error;
  res.status(error.status).json(error.body);
}

export class DashboardClawController {
  runQuery = async (req: Request, res: Response): Promise<void> => {
    try {
      const ctx = clawContext(req.user);
      const parsed = runQueryBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ text: `Invalid request: ${formatIssues(parsed.error.issues)}` });
        return;
      }
      const { dataSourceId, queryPlan } = parsed.data;
      // QueryExecutor.execute repeats this check; pinning here returns a 404 rather than a
      // 200 carrying an error string.
      await requireDataSource(ctx, dataSourceId);

      const plan = { ...queryPlan, dataSourceId, take: MAX_EXPLORATION_ROWS };
      try {
        const result = await executeQueryPlan(plan, {
          workspaceId: ctx.workspaceId,
          bypassCache: true,
        });
        if (result.rowCount === 0) {
          res.json({ text: 'Query returned 0 rows.' });
          return;
        }
        res.json({
          text: `Returned ${result.rowCount} row(s) (capped at ${MAX_EXPLORATION_ROWS}):\n${JSON.stringify(result.rows, null, 2)}`,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown query error';
        res.json({
          text: `Error executing query: ${message}. Re-check table/column names against get_table_schema and try again.`,
        });
      }
    } catch (error) {
      answerRefusal(res, error);
    }
  };

  drillResult = async (req: Request, res: Response): Promise<void> => {
    try {
      const ctx = clawContext(req.user);
      const parsed = emitBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ text: `Invalid request: ${formatIssues(parsed.error.issues)}` });
        return;
      }
      res.json(await runEmitTool('drill_result', ctx, parsed.data));
    } catch (error) {
      answerRefusal(res, error);
    }
  };
}

export const dashboardClawController = new DashboardClawController();
