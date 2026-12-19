import { useQuery } from '@tanstack/react-query';
import { WorkspaceRole } from '@xyne/shared';
import { useAuth } from '../../../hooks/useAuth';
import {
  useClawOrganization,
  useClawOrganizationSurfaces,
} from '../../../hooks/useClawOrganization';
import type { ConnectedSurface } from '../../../services/claw/clawOrgTypes';
import { apiInstance } from '../../../services/clients/apiClient';

/** A workspace the request form offers: its id is what is sent, its name is what is shown. */
export interface SandboxWorkspace {
  id: string;
  name: string;
}

/** One workspace as Spaces lists it for the signed-in person, with their role there. */
export interface SpacesWorkspace {
  id: string;
  name: string;
  role: string;
}

/** The Spaces roles that run a workspace. */
const RUNS_THE_WORKSPACE: readonly string[] = [WorkspaceRole.OWNER, WorkspaceRole.ADMIN];

export const spacesWorkspacesKey = (userId: string | undefined): readonly unknown[] => [
  'spaces-workspaces',
  userId,
];

/** Every workspace Spaces has the signed-in person in (the list the workspace switcher shows). */
export async function listSpacesWorkspaces(): Promise<SpacesWorkspace[]> {
  return (
    (await apiInstance.get<{ workspaces?: SpacesWorkspace[] }>('/auth/workspaces')).data
      .workspaces ?? []
  );
}

/**
 * The workspaces an admin can ask for an environment for, by name: those that are Spaces
 * workspaces of their Claw org (its Spaces rows; one with a row that is not ACTIVE is no workspace
 * of the org to claw-auth either, lib/workspace-org.ts) and where Spaces says they are an admin or
 * owner. claw-auth checks the workspace again when the request is sent.
 */
export function sandboxWorkspaceChoices(
  surfaces: readonly ConnectedSurface[],
  workspaces: readonly SpacesWorkspace[],
): SandboxWorkspace[] {
  const spaces = surfaces.filter(row => row.surfaceId === 'spaces' && row.surfaceTenantId);
  const inactive = new Set(
    spaces.filter(row => row.status !== 'ACTIVE').map(row => row.surfaceTenantId),
  );
  const ofOrg = new Set(spaces.map(row => row.surfaceTenantId).filter(id => !inactive.has(id)));
  const chosen = new Map<string, SandboxWorkspace>();
  for (const { id, name, role } of workspaces) {
    if (ofOrg.has(id) && RUNS_THE_WORKSPACE.includes(role) && !chosen.has(id)) {
      chosen.set(id, { id, name });
    }
  }
  return [...chosen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The request form's workspaces; `workspaces` is undefined while they load or when they can't be read. */
export function useSandboxWorkspaces(): {
  workspaces: SandboxWorkspace[] | undefined;
  error: unknown;
  retry: () => void;
} {
  const { user } = useAuth();
  const org = useClawOrganization();
  const orgId = org.data?.summary.id ?? '';
  const surfaces = useClawOrganizationSurfaces(orgId, Boolean(orgId));
  const spaces = useQuery({
    queryKey: spacesWorkspacesKey(user?.id),
    queryFn: listSpacesWorkspaces,
    enabled: Boolean(user?.id),
    staleTime: 30 * 1000,
  });
  const error = org.error ?? surfaces.error ?? spaces.error ?? null;
  // a person in no Claw org has no workspace of one
  const noOrg = org.isSuccess && !org.data;
  const ready = org.isSuccess && spaces.isSuccess && (noOrg || surfaces.isSuccess);
  return {
    workspaces:
      error || !ready ? undefined : sandboxWorkspaceChoices(surfaces.data ?? [], spaces.data),
    error,
    retry: (): void => {
      for (const query of [org, surfaces, spaces]) {
        if (query.isError) {
          void query.refetch();
        }
      }
    },
  };
}
