import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';
import { emails } from './emails/index.js';

/**
 * `/tickets`: tickets (`/claw` before `/:ticketId/...`). Key order is the mount order. The
 * dashboard's routes take the same params, bodies and answers as their Claw twins: one
 * definition (`claw.*`), two logins.
 */
export const tickets = route('/tickets', {
  claw,
  kanbanCounts: { method: 'POST', path: '/kanban/counts', body: claw.kanbanCounts.body, response: claw.kanbanCounts.response },
  kanbanTrackCounts: {
    method: 'POST',
    path: '/kanban/track-counts',
    body: claw.kanbanTrackCounts.body,
    response: claw.kanbanTrackCounts.response,
  },
  flowRunExportPdf: {
    method: 'POST',
    path: '/flow-run-export/pdf',
    body: claw.flowRunExportPdf.body,
    response: claw.flowRunExportPdf.response,
    file: true,
  },
  myBoardIds: { method: 'GET', path: '/my-board-ids', response: claw.myBoardIds.response },
  boardFields: { method: 'GET', path: '/board-fields', query: claw.boardFields.query, response: claw.boardFields.response },
  workflowMetrics: {
    method: 'GET',
    path: '/workflow-metrics',
    query: claw.workflowMetrics.query,
    response: claw.workflowMetrics.response,
  },
  bulkTags: { method: 'POST', path: '/bulk-tags', body: claw.bulkTags.body, response: claw.bulkTags.response },
  flowGroupBacklog: {
    method: 'POST',
    path: '/:ticketId/flow-groups/:groupId/backlog',
    params: claw.flowGroupBacklog.params,
    response: claw.flowGroupBacklog.response,
  },
  flowGroupSkip: {
    method: 'POST',
    path: '/:ticketId/flow-groups/:groupId/skip',
    params: claw.flowGroupSkip.params,
    response: claw.flowGroupSkip.response,
  },
  latestEmailTags: {
    method: 'GET',
    path: '/:ticketId/latest-email-tags',
    params: claw.latestEmailTags.params,
    response: claw.latestEmailTags.response,
  },
  attachmentsFromConversation: {
    method: 'POST',
    path: '/:ticketId/attachments/from-conversation',
    params: claw.attachmentsFromConversation.params,
    body: claw.attachmentsFromConversation.body,
    response: claw.attachmentsFromConversation.response,
  },
  releaseReportPublish: {
    method: 'POST',
    path: '/:ticketId/release-report/publish',
    params: claw.releaseReportPublish.params,
    response: claw.releaseReportPublish.response,
  },
  merge: { method: 'POST', path: '/:ticketId/merge', params: claw.merge.params, body: claw.merge.body, response: claw.merge.response },
  unmerge: { method: 'POST', path: '/:ticketId/unmerge', params: claw.unmerge.params, response: claw.unmerge.response },
  canvasFromThread: {
    method: 'POST',
    path: '/:ticketId/canvas',
    params: claw.canvasFromThread.params,
    body: claw.canvasFromThread.body,
    response: claw.canvasFromThread.response,
  },
  emails,
});
