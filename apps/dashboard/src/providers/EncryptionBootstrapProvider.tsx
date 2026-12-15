import { ReactNode, useEffect, useMemo } from 'react';
import {
  EncryptionBootstrapProvider as SharedProvider,
  useEncryptionBootstrapInit,
  EncryptionBootstrapContextValue,
} from '@xyne/shared/hooks';
import { useAuth } from './AuthProvider';
import { logger } from '../utils/logger';
import { onTransitKeysDestroyedElsewhere, transitKeyStore } from '../services/transitKeyStore';

interface EncryptionBootstrapProviderProps {
  children: ReactNode;
}

export function EncryptionBootstrapProvider({
  children,
}: EncryptionBootstrapProviderProps): React.ReactElement {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const workspaceId = user?.workspaceId ?? null;
  const scope = useMemo(() => ({ userId, workspaceId }), [userId, workspaceId]);

  const state = useEncryptionBootstrapInit(scope, { keyStore: transitKeyStore, logger });

  // Another tab or window logged out or signed in: the session this page set up for has ended
  // and its keyring's pair is deleted. Loading again checks the session and sets up for the
  // workspace it is in now.
  useEffect(() => onTransitKeysDestroyedElsewhere(() => window.location.reload()), []);

  const value: EncryptionBootstrapContextValue = useMemo(
    () => ({
      config: state.config,
      keyring: state.keyring,
      isReady: state.isReady,
      error: state.error,
      fromSavedSetup: state.fromSavedSetup,
      verification: state.verification,
      reset: state.reset,
      revalidate: state.revalidate,
      submitVerificationCode: state.submitVerificationCode,
      resendVerificationCode: state.resendVerificationCode,
    }),
    [state],
  );

  return <SharedProvider value={value}>{children}</SharedProvider>;
}
