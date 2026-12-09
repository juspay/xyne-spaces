import { db } from '@/database/client';
import { asSystem } from './base';

/** An ACTIVE workspace, and the user its per-workspace work runs as. */
export interface ActiveWorkspace {
  id: string;
  createdBy: string;
}

/**
 * Every ACTIVE workspace, for work that sweeps them all (crons, boot tasks). The only read here:
 * `Workspace` has no workspaceId column (its id is the workspace), and nothing else can answer
 * "every workspace". Callers do each workspace's work in its own scope:
 * `runWithContext({ userId: ws.createdBy, workspaceId: ws.id }, ...)`.
 */
export function listActiveWorkspaces(): Promise<ActiveWorkspace[]> {
  return asSystem(
    ['Workspace'],
    'sweep over every workspace: the list of ACTIVE workspace ids and creators, read before any scope opens',
    () => db.workspace.findMany({ where: { status: 'ACTIVE' }, select: { id: true, createdBy: true } }),
  );
}
