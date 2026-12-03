import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { clawApiRequest } from '@/services/claw/clawRequest';

/** A selectable sandbox repo setup for the "Sandbox repository" picker. */
export interface SandboxRepoOption {
  readonly key: string;
  readonly name: string;
  readonly description?: string;
  readonly repoUrl?: string;
  readonly defaultBranch?: string;
  readonly template?: string;
  readonly sessionTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
}

export function listSandboxRepos(): Promise<SandboxRepoOption[]> {
  return clawApiRequest<SandboxRepoOption[]>('/sandbox/repos');
}

export function useSandboxRepos(): UseQueryResult<SandboxRepoOption[], Error> {
  return useQuery({
    queryKey: ['claw-sandbox-repos'],
    queryFn: listSandboxRepos,
    staleTime: 5 * 60 * 1000,
  });
}

/** A repo cloned into the shared read-only sandbox. */
export interface SbxGitRepoOption {
  readonly key: string;
  readonly path: string;
}

export function useSbxGitRepos(): UseQueryResult<SbxGitRepoOption[], Error> {
  return useQuery({
    queryKey: ['claw-sbx-git-repos'],
    queryFn: () => clawApiRequest<SbxGitRepoOption[]>('/sandbox/sbx-git-repos'),
    staleTime: 5 * 60 * 1000,
  });
}

export interface SandboxDraft {
  sandboxRepo: string;
  forceReadOnlySandbox: boolean;
  /** Repos the read-only sandbox agent focuses on; empty means all (config.sbxGitRepos). */
  sbxGitRepos: string[];
  allowWriteInReadOnlyJob: boolean;
  /** Suppress the "Live preview" thread message when a sandbox starts (config.hideLivePreview). */
  hideLivePreview: boolean;
  researchProductId: string;
  researchRepositoryId: string;
}

interface SandboxShape {
  sandboxRepo?: unknown;
  forceReadOnlySandbox?: unknown;
  sbxGitRepos?: unknown;
  allowWriteInReadOnlyJob?: unknown;
  hideLivePreview?: unknown;
  product_id?: unknown;
  repository_id?: unknown;
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

export function readSandboxDraft(config: Record<string, unknown> | undefined): SandboxDraft {
  const c = (config ?? {}) as SandboxShape;
  return {
    sandboxRepo: str(c.sandboxRepo),
    forceReadOnlySandbox: c.forceReadOnlySandbox === true,
    sbxGitRepos: Array.isArray(c.sbxGitRepos)
      ? c.sbxGitRepos.filter(k => typeof k === 'string')
      : [],
    allowWriteInReadOnlyJob: c.allowWriteInReadOnlyJob === true,
    hideLivePreview: c.hideLivePreview === true,
    researchProductId: str(c.product_id),
    researchRepositoryId: str(c.repository_id),
  };
}

export function applySandbox(
  config: Record<string, unknown> | undefined,
  draft: SandboxDraft,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(config ?? {}) };

  if (draft.sandboxRepo) next['sandboxRepo'] = draft.sandboxRepo;
  else delete next['sandboxRepo'];

  if (draft.forceReadOnlySandbox) next['forceReadOnlySandbox'] = true;
  else delete next['forceReadOnlySandbox'];

  if (draft.sbxGitRepos.length > 0) next['sbxGitRepos'] = draft.sbxGitRepos;
  else delete next['sbxGitRepos'];

  if (draft.allowWriteInReadOnlyJob) next['allowWriteInReadOnlyJob'] = true;
  else delete next['allowWriteInReadOnlyJob'];

  if (draft.hideLivePreview) next['hideLivePreview'] = true;
  else delete next['hideLivePreview'];

  if (draft.researchProductId) next['product_id'] = draft.researchProductId;
  else delete next['product_id'];

  if (draft.researchRepositoryId) next['repository_id'] = draft.researchRepositoryId;
  else delete next['repository_id'];

  return next;
}
