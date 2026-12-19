import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectedSurface } from '../../../../services/claw/clawOrgTypes';

// the test run turns JSX into React.createElement
vi.stubGlobal('React', React);

const { get, org, surfaces } = vi.hoisted(() => ({
  get: vi.fn(),
  /** What useClawOrganization answers. */
  org: { current: {} as Record<string, unknown> },
  /** What useClawOrganizationSurfaces answers, and what it was asked for. */
  surfaces: { current: {} as Record<string, unknown>, asked: [] as unknown[][] },
}));
vi.mock('../../../../services/clients/apiClient', () => ({ apiInstance: { get } }));
vi.mock('../../../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'spaces-user-1' } }),
}));
vi.mock('../../../../hooks/useClawOrganization', () => ({
  useClawOrganization: () => org.current,
  useClawOrganizationSurfaces: (...args: unknown[]) => {
    surfaces.asked.push(args);
    return surfaces.current;
  },
}));

const { listSpacesWorkspaces, sandboxWorkspaceChoices, spacesWorkspacesKey, useSandboxWorkspaces } =
  await import('../useSandboxWorkspaces');

/** A connected surface row of the Claw org, as claw-auth lists them. */
const row = (
  surfaceId: string,
  surfaceTenantId: string,
  status: ConnectedSurface['status'] = 'ACTIVE',
): ConnectedSurface => ({
  id: `${surfaceId}-${surfaceTenantId}-${status}`,
  orgId: 'org-1',
  surfaceId,
  surfaceTenantId,
  status,
  config: null,
  surface: {
    id: surfaceId,
    key: surfaceId,
    identityMode: 'USER_ID',
    supportsUserResolution: true,
    status: 'ACTIVE',
  },
});

const ORG_ROWS = [
  row('spaces', 'ws-admin'),
  row('spaces', 'ws-owner'),
  row('spaces', 'ws-member'),
  row('spaces', 'ws-guest'),
  // switched off in claw-auth: not the org's workspace there either (lib/workspace-org.ts)
  row('spaces', 'ws-off', 'INACTIVE'),
  row('spaces', 'ws-half'),
  row('spaces', 'ws-half', 'INACTIVE'),
  // a Slack team with the same id is no Spaces workspace
  row('slack', 'ws-slack'),
  row('slack', ''),
];

/** The person's workspaces, as Spaces' /auth/workspaces lists them. */
const SPACES = [
  { id: 'ws-admin', name: 'Zeta team', role: 'ADMIN' },
  { id: 'ws-owner', name: 'Alpha team', role: 'OWNER' },
  { id: 'ws-member', name: 'Member team', role: 'MEMBER' },
  { id: 'ws-guest', name: 'Guest team', role: 'GUEST' },
  { id: 'ws-off', name: 'Off team', role: 'ADMIN' },
  { id: 'ws-half', name: 'Half team', role: 'ADMIN' },
  { id: 'ws-slack', name: 'Slack team', role: 'ADMIN' },
  // another Claw org's workspace
  { id: 'ws-elsewhere', name: 'Elsewhere team', role: 'OWNER' },
];

describe('the workspaces a request can be for', () => {
  it("are the Claw org's Spaces workspaces where the person is an admin or owner, by name", () => {
    expect(sandboxWorkspaceChoices(ORG_ROWS, SPACES)).toEqual([
      { id: 'ws-owner', name: 'Alpha team' },
      { id: 'ws-admin', name: 'Zeta team' },
    ]);
  });

  it('are none when the person runs no workspace of the org, or the org has none', () => {
    expect(
      sandboxWorkspaceChoices(
        ORG_ROWS,
        SPACES.map(workspace => ({ ...workspace, role: 'MEMBER' })),
      ),
    ).toEqual([]);
    expect(sandboxWorkspaceChoices([], SPACES)).toEqual([]);
  });

  it("come from Spaces' own list of the person's workspaces", async () => {
    get.mockResolvedValueOnce({ data: { workspaces: SPACES } });
    expect(await listSpacesWorkspaces()).toEqual(SPACES);
    expect(get).toHaveBeenCalledWith('/auth/workspaces');
  });
});

describe('useSandboxWorkspaces', () => {
  const refetch = { org: vi.fn(), surfaces: vi.fn() };
  beforeEach(() => {
    get.mockReset();
    refetch.org.mockReset();
    refetch.surfaces.mockReset();
    surfaces.asked = [];
    org.current = {
      data: { summary: { id: 'org-1' } },
      isSuccess: true,
      isError: false,
      error: null,
      refetch: refetch.org,
    };
    surfaces.current = {
      data: ORG_ROWS,
      isSuccess: true,
      isError: false,
      error: null,
      refetch: refetch.surfaces,
    };
  });

  /** The hook's answer, with Spaces' list already read unless it is null (a page drawn once fetches nothing). */
  function answer(spaces: typeof SPACES | null = SPACES): ReturnType<typeof useSandboxWorkspaces> {
    const client = new QueryClient();
    if (spaces) client.setQueryData(spacesWorkspacesKey('spaces-user-1'), spaces);
    let seen: ReturnType<typeof useSandboxWorkspaces> | undefined;
    const Probe = (): ReactElement | null => {
      seen = useSandboxWorkspaces();
      return null;
    };
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
    return seen!;
  }

  it("asks for the surfaces of the person's own Claw org, and offers what both lists have", () => {
    expect(answer().workspaces).toEqual([
      { id: 'ws-owner', name: 'Alpha team' },
      { id: 'ws-admin', name: 'Zeta team' },
    ]);
    expect(surfaces.asked).toEqual([['org-1', true]]);
  });

  it('has nothing to offer while a list is still loading', () => {
    expect(answer(null).workspaces).toBeUndefined();
    surfaces.current = { ...surfaces.current, data: undefined, isSuccess: false };
    expect(answer().workspaces).toBeUndefined();
  });

  it('offers none to a person in no Claw org, and asks for no surfaces', () => {
    org.current = { ...org.current, data: null };
    surfaces.current = { ...surfaces.current, data: undefined, isSuccess: false };
    expect(answer().workspaces).toEqual([]);
    expect(surfaces.asked).toEqual([['', false]]);
  });

  it('says it could not read a list, and asks again only for the one that failed', () => {
    const failed = new Error('TEST ONLY: no answer');
    surfaces.current = {
      ...surfaces.current,
      data: undefined,
      isSuccess: false,
      isError: true,
      error: failed,
    };
    const { workspaces, error, retry } = answer();
    expect([workspaces, error]).toEqual([undefined, failed]);
    retry();
    expect([refetch.surfaces.mock.calls.length, refetch.org.mock.calls.length]).toEqual([1, 0]);
  });
});
