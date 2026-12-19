import { lazy } from 'react';
import type { RouteObject } from 'react-router-dom';
import { SANDBOX_PROFILE_EDIT_PATH, SANDBOX_REQUEST_NEW_PATH } from '../environments/sandboxPaths';
import { RequireClawOrgAdmin } from './RequireClawAdmin';

const AISandboxProfileScreen = lazy(() => import('./AISandboxProfileScreen'));
const AISandboxEnvironmentRequestScreen = lazy(() => import('./AISandboxEnvironmentRequestScreen'));

/**
 * The sandbox pages under `/:workspaceId/ai`: asking for a new environment and asking for a change
 * of a profile. Claw org admins only, as claw-auth's routes behind them are. Both live under the
 * Admin Panel's address (sandboxPaths.ts); their old addresses are gone.
 */
export const sandboxRoutes: RouteObject[] = [
  {
    path: SANDBOX_PROFILE_EDIT_PATH,
    element: (
      <RequireClawOrgAdmin>
        <AISandboxProfileScreen />
      </RequireClawOrgAdmin>
    ),
  },
  {
    path: SANDBOX_REQUEST_NEW_PATH,
    element: (
      <RequireClawOrgAdmin>
        <AISandboxEnvironmentRequestScreen />
      </RequireClawOrgAdmin>
    ),
  },
];
