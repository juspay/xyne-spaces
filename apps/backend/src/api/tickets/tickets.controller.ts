import { api, type AnyRouteContract } from '@xyne/shared';
import { type AccessChecks, type Controller, type ControllerFn, type ControllerOptions, controller } from '@/framework/api';
import { routeAcl } from '@/framework/dashboardAccess';
import {
  clawAttachmentsFromConversation,
  clawBoardFields,
  clawBulkTags,
  clawCanvasFromThread,
  clawFlowGroupBacklog,
  clawFlowGroupSkip,
  clawFlowRunExportPdf,
  clawKanbanCounts,
  clawKanbanTrackCounts,
  clawLatestEmailTags,
  clawMerge,
  clawMyBoardIds,
  clawReleaseReportPublish,
  clawUnmerge,
  clawWorkflowMetrics,
} from './claw/claw.controller';

/**
 * The dashboard's ticket routes (/tickets/...). Each runs its Claw twin's controller
 * (claw/claw.controller.ts): the same shared logic, grants, refusals and answers, under the
 * dashboard's contract and session login. As under the Express /api/tickets mount, the route ACL
 * runs first, ahead of the route's own grant.
 */
function dashboardTwin<C extends AnyRouteContract>(
  contract: C,
  claw: { readonly options: ControllerOptions<C, AccessChecks>; readonly fn: ControllerFn<C, AccessChecks> },
): Controller<C> {
  return controller(contract, { ...claw.options, checks: { acl: routeAcl(), ...claw.options.checks } }, claw.fn);
}

export const ticketKanbanCounts = dashboardTwin(api.tickets.kanbanCounts, clawKanbanCounts);
export const ticketKanbanTrackCounts = dashboardTwin(api.tickets.kanbanTrackCounts, clawKanbanTrackCounts);
export const ticketFlowRunExportPdf = dashboardTwin(api.tickets.flowRunExportPdf, clawFlowRunExportPdf);
export const ticketMyBoardIds = dashboardTwin(api.tickets.myBoardIds, clawMyBoardIds);
export const ticketBoardFields = dashboardTwin(api.tickets.boardFields, clawBoardFields);
export const ticketWorkflowMetrics = dashboardTwin(api.tickets.workflowMetrics, clawWorkflowMetrics);
export const ticketBulkTags = dashboardTwin(api.tickets.bulkTags, clawBulkTags);
export const ticketFlowGroupBacklog = dashboardTwin(api.tickets.flowGroupBacklog, clawFlowGroupBacklog);
export const ticketFlowGroupSkip = dashboardTwin(api.tickets.flowGroupSkip, clawFlowGroupSkip);
export const ticketLatestEmailTags = dashboardTwin(api.tickets.latestEmailTags, clawLatestEmailTags);
export const ticketAttachmentsFromConversation = dashboardTwin(api.tickets.attachmentsFromConversation, clawAttachmentsFromConversation);
export const ticketReleaseReportPublish = dashboardTwin(api.tickets.releaseReportPublish, clawReleaseReportPublish);
export const ticketMerge = dashboardTwin(api.tickets.merge, clawMerge);
export const ticketUnmerge = dashboardTwin(api.tickets.unmerge, clawUnmerge);
export const ticketCanvasFromThread = dashboardTwin(api.tickets.canvasFromThread, clawCanvasFromThread);
