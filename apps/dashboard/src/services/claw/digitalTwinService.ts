// Digital Twin control endpoints (`/api/v1/digital-twin/...`). These use the
// standard `{ success, data }` envelope and `x-user-id` auth, so they route
// through `clawApiRequest` (which prepends `/api/v1`, adds the header, and
// unwraps `.data`). The user-scoped Hindsight memory-bank calls live in
// `digitalTwinMemoryService.ts`.

import { clawApiRequest, openClawTwinTexts } from './clawRequest';
import { sealClawText } from './clawDevice';
import type {
  DigitalTwinMemoryFile,
  DigitalTwinRespondPolicy,
  DigitalTwinCandidate,
  DigitalTwinClusterPreview,
  DigitalTwinEstimate,
  DigitalTwinMetrics,
  DigitalTwinStatus,
} from './digitalTwinTypes';

export function getDigitalTwinStatus(userId: string): Promise<DigitalTwinStatus> {
  return clawApiRequest<DigitalTwinStatus>('/digital-twin/status', { userId });
}

export function getDigitalTwinEstimate(
  userId: string,
  from: string,
  to: string,
): Promise<DigitalTwinEstimate> {
  const qs = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  return clawApiRequest<DigitalTwinEstimate>(`/digital-twin/estimate${qs}`, { userId });
}

export function enableDigitalTwin(
  userId: string,
  backfill: { from: string; to: string } | null,
): Promise<{ enabled: boolean; enabledAt: string; backfillJobIds: string[] }> {
  return clawApiRequest('/digital-twin/enable', {
    userId,
    method: 'POST',
    body: JSON.stringify({ backfill }),
  });
}

export function disableDigitalTwin(
  userId: string,
  deleteMemories: boolean,
): Promise<{
  disabled: boolean;
  deleting: boolean;
  cancelledJobs: number;
  deletedCandidates?: number;
  deletedHindsight?: number;
}> {
  return clawApiRequest('/digital-twin/disable', {
    userId,
    method: 'POST',
    body: JSON.stringify({ deleteMemories }),
  });
}

export async function listDigitalTwinClusters(
  userId: string,
): Promise<{ clusters: DigitalTwinClusterPreview[] }> {
  return openClawTwinTexts(
    await clawApiRequest<{ clusters: DigitalTwinClusterPreview[] }>('/digital-twin/clusters', {
      userId,
    }),
  );
}

export async function getDigitalTwinCluster(
  userId: string,
  subsystem: string,
): Promise<{ subsystem: string; candidates: DigitalTwinCandidate[] }> {
  return openClawTwinTexts(
    await clawApiRequest<{ subsystem: string; candidates: DigitalTwinCandidate[] }>(
      `/digital-twin/clusters/${encodeURIComponent(subsystem)}`,
      { userId },
    ),
  );
}

export function approveDigitalTwinCluster(
  userId: string,
  subsystem: string,
  candidateIds?: string[],
): Promise<{ processing?: boolean; count?: number }> {
  return clawApiRequest(`/digital-twin/clusters/${encodeURIComponent(subsystem)}/approve`, {
    userId,
    method: 'POST',
    body: JSON.stringify(candidateIds ? { candidateIds } : {}),
  });
}

export function patchDigitalTwinCandidate(
  userId: string,
  id: string,
  patch: { editedText?: string; status?: 'approved' | 'rejected' },
): Promise<{ id: string; status: string }> {
  return clawApiRequest(`/digital-twin/candidates/${encodeURIComponent(id)}`, {
    userId,
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function updateDigitalTwinSettings(
  userId: string,
  patch: {
    responseSuffix?: string | null;
    memoryApprovalMode?: 'manual' | 'auto';
    memoryAutoApproveMinScore?: number;
    respondPolicy?: DigitalTwinRespondPolicy;
  },
): Promise<{
  responseSuffix: string;
  memoryApprovalMode: string;
  memoryAutoApproveMinScore: number;
  respondPolicy: DigitalTwinRespondPolicy;
}> {
  return clawApiRequest('/digital-twin/settings', {
    userId,
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

// Runs in the background on the server (202, no count); poll status.memoryDeleteInProgress.
export function deleteDigitalTwinMemories(
  userId: string,
  scope: { mode: 'all' } | { mode: 'range'; from: string; to: string },
): Promise<{ deleting: boolean }> {
  return clawApiRequest('/digital-twin/memories/delete', {
    userId,
    method: 'POST',
    body: JSON.stringify(scope),
  });
}

export function uploadDigitalTwinMd(
  userId: string,
  filename: string,
  content: string,
): Promise<{ filename: string; candidatesCreated: number }> {
  return clawApiRequest('/digital-twin/upload-md', {
    userId,
    method: 'POST',
    body: JSON.stringify({ filename, content }),
  });
}

export function getDigitalTwinMetrics(userId: string, days?: number): Promise<DigitalTwinMetrics> {
  const qs = days ? `?days=${days}` : '';
  return clawApiRequest<DigitalTwinMetrics>(`/digital-twin/metrics${qs}`, { userId });
}

export function pauseDigitalTwinBackfill(userId: string): Promise<{ paused: boolean }> {
  return clawApiRequest('/digital-twin/backfill/pause', { userId, method: 'POST' });
}

export function resumeDigitalTwinBackfill(userId: string): Promise<{ resumed: number }> {
  return clawApiRequest('/digital-twin/backfill/resume', { userId, method: 'POST' });
}

export function listDigitalTwinMemoryFiles(
  userId: string,
): Promise<{ files: DigitalTwinMemoryFile[]; maxLoaded: number; maxChars: number }> {
  return clawApiRequest('/digital-twin/memory-files', { userId, texts: 'memoryFiles' });
}

const memoryFilePath = (name: string): string =>
  `/digital-twin/memory-files/${encodeURIComponent(name)}`;

export async function saveDigitalTwinMemoryFile(
  userId: string,
  name: string,
  content: string,
): Promise<{ file: DigitalTwinMemoryFile; truncated: boolean }> {
  const memoryFile = { agentSlug: 'digital-twin', name, shared: false };
  return clawApiRequest(memoryFilePath(name), {
    userId,
    texts: 'memoryFiles',
    method: 'PUT',
    body: JSON.stringify({ content: await sealClawText('memory-file', { memoryFile }, content) }),
  });
}

export function setDigitalTwinMemoryFileLoad(
  userId: string,
  name: string,
  load: boolean,
): Promise<{ file: DigitalTwinMemoryFile }> {
  return clawApiRequest(`${memoryFilePath(name)}/load`, {
    userId,
    texts: 'memoryFiles',
    method: 'POST',
    body: JSON.stringify({ load }),
  });
}

export function deleteDigitalTwinMemoryFile(
  userId: string,
  name: string,
): Promise<{ deleted: boolean }> {
  return clawApiRequest(memoryFilePath(name), { userId, method: 'DELETE' });
}

/** Starts a background rebuild (202); the files are overwritten as it finishes. */
export function synthesizeDigitalTwinPersona(userId: string): Promise<{ status: string }> {
  return clawApiRequest('/digital-twin/synthesize', { userId, method: 'POST' });
}
