import { Navigate } from 'react-router-dom';
import type { ReactElement, ReactNode } from 'react';
import { useAuth } from '../../../hooks/useAuth';
import { useClawAdminAccessQuery } from '../../../hooks/useClawAdminAccess';
import { useHasResourceAccess } from '../../../hooks/usePermissions';

export function RequireClawAdmin({
  children,
  orSdlcAdmin = false,
}: {
  children: ReactNode;
  orSdlcAdmin?: boolean;
}): ReactElement | null {
  const { user } = useAuth();
  const { isAgentAdmin, isLoading } = useClawAdminAccessQuery(user?.id);
  const isSdlcAdmin = useHasResourceAccess('SDLC');

  if (orSdlcAdmin && isSdlcAdmin) return <>{children}</>;
  if (isLoading) return null;
  if (!isAgentAdmin) return <Navigate to='../chat/new' replace />;
  return <>{children}</>;
}

/**
 * Claw org admins only: the sandbox screens. An agent admin (who may open the Admin Panel) or an
 * agent's owner is sent away like anyone else; claw-auth refuses them those routes too.
 */
export function RequireClawOrgAdmin({ children }: { children: ReactNode }): ReactElement | null {
  const { user } = useAuth();
  const { isOrgAdmin, isLoading } = useClawAdminAccessQuery(user?.id);

  if (isLoading) return null;
  if (!isOrgAdmin) return <Navigate to='../chat/new' replace />;
  return <>{children}</>;
}
