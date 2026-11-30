import { Router } from 'express';
import { dashboardClawController as ctrl } from '@/controllers/dashboardClawController';

// Tool endpoints for the dashboard-ai Claw agent (called by the
// xyne-dashboard MCP server, not by the browser). Mounted behind
// authenticateUserOrApp in app.ts. The other tools are typed routes
// (api.dashboard.claw).
export const dashboardClawRouter = Router()
  .post('/run-query', ctrl.runQuery)
  .post('/drill-result', ctrl.drillResult);
