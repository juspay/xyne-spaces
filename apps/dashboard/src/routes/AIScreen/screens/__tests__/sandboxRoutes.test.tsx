import React, { isValidElement } from 'react';
import { matchRoutes, type RouteObject } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('React', React);
vi.mock('../../../../hooks/useAuth', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../../../../hooks/useClawAdminAccess', () => ({ useClawAdminAccessQuery: () => ({}) }));
vi.mock('../../../../hooks/usePermissions', () => ({ useHasResourceAccess: () => false }));

import {
  adminSandboxTabUrl,
  sandboxProfileEditUrl,
  sandboxRequestNewUrl,
} from '../../environments/sandboxPaths';
import { RequireClawOrgAdmin } from '../RequireClawAdmin';
import { sandboxRoutes } from '../sandboxRoutes';

// as AppRoot mounts them: inside /:workspaceId/ai
const tree: RouteObject[] = [{ path: '/:workspaceId/ai', children: sandboxRoutes }];
const matchAt = (url: string) => matchRoutes(tree, url)?.at(-1);

describe('the sandbox pages', () => {
  it('are each behind the org-admin gate, the profile edit page included', () => {
    expect(sandboxRoutes.length).toBe(2);
    for (const route of sandboxRoutes) {
      expect(isValidElement(route.element) && route.element.type, route.path).toBe(
        RequireClawOrgAdmin,
      );
    }
  });

  it('live inside the Admin Panel, so the sidebar marks Admin and not New Chat', () => {
    // AISidebar marks the item whose address the page's address contains: '/ai/admin' for Admin
    for (const url of [sandboxRequestNewUrl('ws-1'), sandboxProfileEditUrl('ws-1', 'acme-web')]) {
      expect(url.startsWith('/ws-1/ai/admin/sandbox/'), url).toBe(true);
    }
    expect(matchAt(sandboxRequestNewUrl('ws-1'))?.route.path).toBe('admin/sandbox/request/new');
    expect(matchAt(sandboxProfileEditUrl('ws-1', 'acme-web'))?.route.path).toBe(
      'admin/sandbox/profile/:key/edit',
    );
  });

  it('hand the profile key to the edit page as it was, odd characters included', () => {
    for (const key of ['acme-web', 'acme.web_2', 'a b/c?d']) {
      expect(matchAt(sandboxProfileEditUrl('ws-1', key))?.params['key']).toBe(key);
    }
  });

  it('are gone from their old addresses: no page, no redirect', () => {
    expect(matchAt('/ws-1/ai/environments/request/new')).toBeUndefined();
    expect(matchAt('/ws-1/ai/environments/profile/acme-web/edit')).toBeUndefined();
  });

  it('go back to the Admin Panel’s Sandbox tab', () => {
    expect(adminSandboxTabUrl('ws-1')).toBe('/ws-1/ai/admin?tab=sandbox');
    expect(adminSandboxTabUrl(undefined)).toBe('/ai/admin?tab=sandbox');
  });
});
