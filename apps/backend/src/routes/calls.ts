import { Router } from 'express';
import { callController } from '@/controllers/callController';
import { uploadSingle } from '@/middleware/upload';
import { workspaceScopedRoute } from '@/database/tenant/context';
// Disabled (LLM)
// import { summaryTemplateController } from '@/controllers/summaryTemplateController';
// Disabled (LLM)
// import { recordingGoogleDocController } from '@/controllers/recordingGoogleDocController';
import { callBackgroundController } from '@/controllers/callBackgroundController';

const router = Router();

// Most call routes are typed routes (api/calls). What is left here answers a file, takes an
// upload, or is shared with the SDK (initiate, join, leave).

// Call management endpoints
router.post('/initiate', callController.initiateCall);
// The call link is the invitation: anyone in the call's workspace may join, invited
// or not. The per-user call ACL would hide an uninvited call and answer 404, so the
// handler's lookups run at workspace scope. joinCall still checks the workspace itself.
router.post('/join', workspaceScopedRoute, callController.joinCall);

// Recordings endpoints (HEADLESS calls)
// Disabled (LLM)
// router.post('/recordings/:callId/generate-summary', callController.regenerateRecordingSummary);
// router.post('/recordings/:callId/generate-labels', callController.regenerateRecordingLabels);
// Disabled (LLM)
// router.post('/recordings/:callId/export-google-doc', recordingGoogleDocController.export);
// router.get('/recordings/:callId/google-doc-compose-context', recordingGoogleDocController.context);
// Disabled (LLM)
// router.get('/summary-templates', summaryTemplateController.list);
// router.post('/summary-templates', summaryTemplateController.create);
// router.post('/summary-templates/bulk', summaryTemplateController.bulkCreate);
// router.post('/summary-templates/ai/draft-context', summaryTemplateController.draftContext);
// router.post('/summary-templates/ai/suggest-sections', summaryTemplateController.suggestSections);
// router.post('/summary-templates/ai/test-selection', summaryTemplateController.testSelection);
// router.post('/summary-templates/ai/test-output', summaryTemplateController.testOutput);
// router.post(
//   '/summary-templates/ai/generate-system-prompt',
//   summaryTemplateController.generateSystemPrompt
// );
// router.get('/summary-templates/publication/context', summaryTemplateController.publicationContext);
// router.get('/summary-templates/:templateId/shares', summaryTemplateController.listShares);
// router.post('/summary-templates/:templateId/sharing', summaryTemplateController.manageSharing);
// router.post(
//   '/summary-templates/:templateId/publication',
//   summaryTemplateController.managePublication
// );
// router.patch('/summary-templates/:templateId', summaryTemplateController.update);
// router.delete('/summary-templates/:templateId', summaryTemplateController.delete);
// Pulse org list proxy (must be before /:callId wildcard); requires ?channelId of a Pulse-enabled channel the user belongs to
// Disabled (LLM)
// router.get('/pulse-orgs', callController.getPulseOrgs);
// Preset backgrounds for the call background picker (Superposition-driven).
router.get('/backgrounds/:id/image', callBackgroundController.image);

// Disabled (LLM)
// router.post('/summary-prompt/edit', callController.editSummaryPrompt);

// Download transcript endpoint (downloads transcript file from GCS)
router.get('/:callId/download-transcript', callController.downloadTranscript);

// Download recording endpoint (streams the call's latest recording — legacy/headless player)
router.get('/:callId/download-recording', callController.downloadRecording);

// In-call recordings (call_recordings table) — per-recording download
router.get('/:callId/recordings/:recordingId/download', callController.downloadCallRecording);

// Save in-call whiteboard PNG page - creates the MessageAttachment row at call end or page delete
router.post(
  '/:callId/save-whiteboard',
  uploadSingle({ fieldName: 'file', maxBytes: 15 * 1024 * 1024 }),
  callController.saveWhiteboardAttachment,
);

// PRD Generation endpoint (generates PRD canvas from call transcript)
// Disabled (LLM)
// router.post('/:callId/generate-prd', callController.generatePRD);

// Detailed Summary Generation endpoint (generates comprehensive summary from call transcript)
// Disabled (LLM)
// router.post('/:callId/generate-detailed-summary', callController.generateDetailedSummary);

// Rewrite a call's detailed summary with a chosen summary template
// Disabled (LLM)
// router.post('/:callId/generate-summary', callController.regenerateRecordingSummary);

// Export to Google Docs.
// Disabled (LLM)
// router.get('/:callId/google-doc-compose-context', recordingGoogleDocController.context);
// router.post('/:callId/export-google-doc', recordingGoogleDocController.export);

// Leave call endpoint
router.post('/:callId/leave', callController.leaveCall);

// Pulse actionable proxy (keeps Pulse credentials server-side)
// Disabled (LLM)
// router.post('/:callId/pulse-actionable', callController.createPulseActionable);

export default router;
