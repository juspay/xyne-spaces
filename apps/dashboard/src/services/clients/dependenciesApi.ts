import axios from 'axios';
import { apiInstance } from './apiClient';

export type DependencyStrength = 'SOFT' | 'HARD';
export type DependencyKind = 'BLOCKS' | 'CHILD';
export type DependencyPrimaryState =
  | 'Blocked'
  | 'Needs review'
  | 'At risk'
  | 'Paused'
  | 'Gated later'
  | 'Unblocked';

/**
 * An edge as the server returns it to this viewer. An endpoint the viewer cannot read is replaced
 * by an opaque `restricted:` id and its stage and free text are removed.
 */
export interface DependencyEdgeView {
  id: string;
  kind: DependencyKind;
  strength: DependencyStrength;
  blockerTicketId: string;
  dependentTicketId: string;
  gatedStageId: string | null;
  satisfiedStageId: string | null;
  satisfiedAt: string | null;
  reviewNeededAt: string | null;
  override: { at: string; by: null; reason: null } | null;
  restricted: boolean;
}

export interface DependencyTicketView {
  id: string;
  title: string;
  xyneId: string | null;
  boardId: string;
  stageName: string;
  assignedTo: string | null;
  eta: string | null;
}

export interface DependencyBoardView {
  id: string;
  boardType: string;
  metadata: { dependencyPolicy: BoardDependencyPolicy };
}

export interface DependencyStageView {
  id: string;
  boardId: string;
  name: string;
  sequenceNumber: number;
  defaultTicketStatusV2: string;
  eta?: number | null;
}

export interface BoardDependencyPolicy {
  defaultStrength: DependencyStrength;
  hardGateStageIds: string[];
  automationOnSoftGate: 'PROCEED' | 'STOP';
}

export interface DependencyReadResponse {
  edges: DependencyEdgeView[];
  tickets: DependencyTicketView[];
  boards: DependencyBoardView[];
  stages: DependencyStageView[];
  states: Record<
    string,
    {
      primary: DependencyPrimaryState | null;
      blockedBy: string[];
      blocking: string[];
      atRiskDays?: number;
      /** Everything upstream and downstream, counted through the whole chain. */
      chain?: { upstream: number; downstream: number };
    } | null
  >;
}

export interface DependencyGatePreviewBlocker {
  edgeId: string;
  ticketId: string;
  xyneId: string | null;
  title: string;
  boardId: string;
  stageName: string;
  assignedTo: string | null;
  eta: number | null;
  needsStageName: string | null;
  strength: DependencyStrength;
}

export interface DependencyGatePreview {
  gated: boolean;
  hard: boolean;
  blockers: DependencyGatePreviewBlocker[];
  restrictedCount: number;
}

export interface DependencySettingsInput {
  strength: DependencyStrength;
  gatedStageId: string | null;
  satisfiedStageId: string | null;
}

export type DependencyFilterKind =
  | 'HAS_OPEN_BLOCKERS'
  | 'BLOCKING_OTHERS'
  | 'WAITING_ON_ME'
  | 'NEEDS_REVIEW';

export interface CancelOpenResult {
  cancelled: number;
  skipped: Array<{
    ticketId: string;
    xyneId: string | null;
    reason: 'NO_PERMISSION' | 'NO_CANCEL_STAGE' | 'GATED' | 'NEEDS_APPROVAL' | 'FAILED';
  }>;
  restrictedCount: number;
}

/** The server answers 404 for every dependency route while the feature is off for the workspace. */
export function isDependenciesDisabledError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 404;
}

/** The message and code of a refused dependency request, when the server sent them. */
export function dependencyErrorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const body = error.response?.data as { error?: string } | undefined;
    if (body?.error) return body.error;
  }
  return error instanceof Error ? error.message : fallback;
}

const READ_CHUNK = 200;

function appendUnique<T extends { id: string }>(
  into: T[],
  seen: Set<string>,
  rows: readonly T[],
): void {
  for (const row of rows) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      into.push(row);
    }
  }
}

export async function readDependencies(
  ticketIds: readonly string[],
): Promise<DependencyReadResponse> {
  const merged: DependencyReadResponse = {
    edges: [],
    tickets: [],
    boards: [],
    stages: [],
    states: {},
  };
  const seen = {
    edges: new Set<string>(),
    tickets: new Set<string>(),
    boards: new Set<string>(),
    stages: new Set<string>(),
  };
  for (let i = 0; i < ticketIds.length; i += READ_CHUNK) {
    const { data } = await apiInstance.post<DependencyReadResponse>('/tickets/dependencies/read', {
      ticketIds: ticketIds.slice(i, i + READ_CHUNK),
    });
    appendUnique(merged.edges, seen.edges, data.edges);
    appendUnique(merged.tickets, seen.tickets, data.tickets);
    appendUnique(merged.boards, seen.boards, data.boards);
    appendUnique(merged.stages, seen.stages, data.stages);
    Object.assign(merged.states, data.states);
  }
  return merged;
}

export async function previewDependencyMove(input: {
  ticketId: string;
  stageName?: string;
  statusV2?: 'COMPLETED' | 'CANCELLED';
}): Promise<DependencyGatePreview> {
  const { data } = await apiInstance.post<DependencyGatePreview>(
    '/tickets/dependencies/preview-move',
    input,
  );
  return data;
}

export async function createDependency(
  input: DependencySettingsInput & {
    sourceTicketId: string;
    targetTicketId: string;
  },
): Promise<{ id: string }> {
  const { data } = await apiInstance.post<{ id: string }>('/tickets/dependencies', input);
  return data;
}

export async function updateDependency(id: string, input: DependencySettingsInput): Promise<void> {
  await apiInstance.patch(`/tickets/dependencies/${encodeURIComponent(id)}`, input);
}

export async function removeDependency(id: string): Promise<void> {
  await apiInstance.delete(`/tickets/dependencies/${encodeURIComponent(id)}`);
}

export async function satisfyDependency(id: string): Promise<void> {
  await apiInstance.post(`/tickets/dependencies/${encodeURIComponent(id)}/satisfy`);
}

export async function updateSubTicketGating(
  mappingId: string,
  input: Omit<DependencySettingsInput, 'satisfiedStageId'>,
): Promise<void> {
  await apiInstance.patch(`/tickets/sub-ticket-gating/${encodeURIComponent(mappingId)}`, input);
}

export async function listTicketIdsByDependencyFilter(
  kind: DependencyFilterKind,
  boardId?: string,
): Promise<{ ticketIds: string[]; truncated: boolean }> {
  const { data } = await apiInstance.post<{ ticketIds: string[]; truncated: boolean }>(
    '/tickets/dependencies/filter-ids',
    { kind, ...(boardId ? { boardId } : {}) },
  );
  return data;
}

export async function cancelOpenSubTickets(ticketId: string): Promise<CancelOpenResult> {
  const { data } = await apiInstance.post<CancelOpenResult>(
    `/tickets/${encodeURIComponent(ticketId)}/sub-tickets/cancel-open`,
  );
  return data;
}

export async function nudgeBlocker(edgeId: string): Promise<void> {
  await apiInstance.post(`/tickets/dependencies/${encodeURIComponent(edgeId)}/nudge`);
}
