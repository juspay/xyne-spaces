import { mkdirSync } from 'fs';
import { join } from 'path';
import { orgDataPath } from '../../org/org-context';

export function localHarnessWorkspaceDir(): string {
  const dir = orgDataPath('local-harness', 'workspace');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function localHarnessRunsRoot(): string {
  const dir = join(localHarnessWorkspaceDir(), 'runs');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function sanitizeRunDirName(conversationId: string): string {
  const cleaned = conversationId.replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+/, '').slice(0, 128);
  return cleaned || 'run';
}

export function localHarnessRunDir(conversationId: string): string {
  const dir = join(localHarnessRunsRoot(), sanitizeRunDirName(conversationId));
  mkdirSync(dir, { recursive: true });
  return dir;
}
