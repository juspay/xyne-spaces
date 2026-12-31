import { currentWorkspaceId } from '@/database/tenant/context';
import {
  deskMetricsRepository,
  type DeskMetricsQueryParams,
} from '@/database/repositories/deskMetricsRepository';
import { getDeskAssignmentOverview as readDeskAssignmentOverview } from '@/services/deskAssignmentOverviewService';
import { getDeskAgentHours as readDeskAgentHours } from '@/services/deskAgentHoursService';
import { asService } from './base';
import { DESK_METRICS_TABLES } from './deskMetricsRepository';

const REASON =
  "desk metrics: labels, names and ticket fields are read for the desk's workspace, the scope its numbers cover (the controller already decided who may see the desk)";

function deskWorkspaceId(): string {
  const workspaceId = currentWorkspaceId();
  if (!workspaceId) throw new Error('desk metrics: no workspace in context');
  return workspaceId;
}

/**
 * The desk dashboard, read for the desk's workspace: its numbers come from raw SQL over every
 * ticket on the desk, so the plain reads joined to them must see those same tickets.
 */
export function getDeskMetrics(params: DeskMetricsQueryParams) {
  return asService(DESK_METRICS_TABLES, REASON, 'desk-metrics', deskWorkspaceId(), () =>
    deskMetricsRepository.getMetrics(params),
  );
}

/** The agent-facing desk metrics run, read for the desk's workspace like getDeskMetrics. */
export function queryDeskMetrics(params: Parameters<typeof deskMetricsRepository.queryMetrics>[0]) {
  return asService(DESK_METRICS_TABLES, REASON, 'desk-metrics', deskWorkspaceId(), () =>
    deskMetricsRepository.queryMetrics(params),
  );
}

/**
 * The desk's queue view, read for the desk's workspace: it counts every member's tickets and
 * pauses, not only the ones the caller can see.
 */
export function getDeskAssignmentOverview(params: Omit<Parameters<typeof readDeskAssignmentOverview>[0], 'workspaceId'>) {
  const workspaceId = deskWorkspaceId();
  return asService(
    ['Ticket', 'TicketActivity', 'User', 'UserGroup', 'UserGroupMapping', 'UserAssignmentState', 'ClassificationMapping', 'AuditLog', 'AuditLogChange'],
    REASON,
    'desk-metrics',
    workspaceId,
    () => readDeskAssignmentOverview({ ...params, workspaceId }),
  );
}

/** The desk's closes by agent and hour, read for the desk's workspace: it counts every agent's tickets. */
export function getDeskAgentHours(params: Omit<Parameters<typeof readDeskAgentHours>[0], 'workspaceId'>) {
  const workspaceId = deskWorkspaceId();
  return asService(
    ['Ticket', 'TicketActivity', 'User', 'UserGroup', 'UserGroupMapping', 'ClassificationMapping', 'Stage', 'EmailChannelPreference'],
    REASON,
    'desk-metrics',
    workspaceId,
    () => readDeskAgentHours({ ...params, workspaceId }),
  );
}
