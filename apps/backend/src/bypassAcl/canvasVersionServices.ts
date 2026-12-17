import type { CanvasBlob } from '@xyne/shared/crypto/canvasBlob';
import { SYSTEM_USER_ID } from '@/database/tenant/context';
import { deleteCanvasVersion, getCanvasVersion, hasCanvasVersion, putCanvasVersion } from '@/services/canvasVersionStore';
import { inWorkspace } from './base';

// canvasVersionStore encrypts the object under the canvas's store key, whoever the caller is; a read hands it on as stored.
const REASON = 'canvas version GCS object: the canvas workspace storage key, access checked by the caller';
const scope = (workspaceId: string) => ({ userId: SYSTEM_USER_ID, workspaceId, auditUserId: null });

export function putCanvasVersionObject(workspaceId: string, canvasId: string, versionId: string, blob: CanvasBlob): Promise<void> {
  return inWorkspace(['CanvasVersion'], REASON, scope(workspaceId), () => putCanvasVersion(canvasId, versionId, blob));
}

export function getCanvasVersionObject(workspaceId: string, canvasId: string, versionId: string): Promise<string | null> {
  return inWorkspace(['CanvasVersion'], REASON, scope(workspaceId), () => getCanvasVersion(canvasId, versionId));
}

export function hasCanvasVersionObject(workspaceId: string, canvasId: string, versionId: string): Promise<boolean> {
  return inWorkspace(['CanvasVersion'], REASON, scope(workspaceId), () => hasCanvasVersion(canvasId, versionId));
}

export function deleteCanvasVersionObject(workspaceId: string, canvasId: string, versionId: string): Promise<void> {
  return inWorkspace(['CanvasVersion'], REASON, scope(workspaceId), () => deleteCanvasVersion(canvasId, versionId));
}
