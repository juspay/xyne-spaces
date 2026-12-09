// Legacy Express routes: no contract in @xyne/spec. This list only shrinks: a new route is a typed
// route (its contract in packages/spec/src/contract/api/, its controller through controller(api.<route>, ...)).
// Migrated or deleted a route? Remove its line. Written by scripts/validate-api-contracts.mjs --write;
// checked at commit and in CI (that script) and at startup (legacyRoutes.ts). Owned in .github/CODEOWNERS.
export const LEGACY_ROUTES: readonly string[] = [
  'apps/backend/src/app.ts USE /api/v1',
  'apps/backend/src/routes/aiRetriggerRoutes.ts GET /status',
  'apps/backend/src/routes/aiRetriggerRoutes.ts POST /',
  'apps/backend/src/routes/aiRoutes.ts POST /generate-title',
  'apps/backend/src/routes/aiRoutes.ts POST /rewrite-email',
  'apps/backend/src/routes/assistantRoute.ts POST /',
  'apps/backend/src/routes/canvas.ts POST /create',
  'apps/backend/src/routes/canvas.ts POST /upload',
  'apps/backend/src/routes/deskReportPanelRoutes.ts GET /:channelId/latest',
  'apps/backend/src/routes/deskReportPanelRoutes.ts GET /:channelId/view',
  'apps/backend/src/routes/deskReportPanelRoutes.ts POST /:channelId/generate',
  'apps/backend/src/routes/emailClassification.ts GET /ai-categories',
  'apps/backend/src/routes/emailClassification.ts PATCH /tickets/:ticketId/raw-field',
  'apps/backend/src/routes/emailClassification.ts POST /preview',
  'apps/backend/src/routes/emailClassification.ts PUT /tickets/:ticketId/override-values',
  'apps/backend/src/routes/mettleTeamMembersRoutes.ts GET /',
  'apps/backend/src/routes/priorityClassificationRoutes.ts POST /preview',
  'apps/backend/src/routes/priorityClassificationRoutes.ts PUT /config',
  'apps/backend/src/routes/summarize.ts GET /channel/:channelId',
  'apps/backend/src/routes/summarize.ts GET /email-thread/:conversationId',
  'apps/backend/src/routes/summarize.ts GET /thread/:conversationId',
  'apps/backend/src/routes/summarize.ts POST /searchMessage',
  'apps/backend/src/routes/vespaSearch.ts GET /',
  'apps/backend/src/routes/vespaSearch.ts GET /intent',
  'apps/backend/src/routes/vespaSearch.ts POST /',
  'apps/backend/src/routes/vespaSearch.ts POST /',
  'apps/backend/src/sdlc/cleanup/routes.ts POST /multirepo-backfill',
];
