import { useEffect, useRef, useMemo, useState, useCallback } from 'react';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { createYjsProvider, EVENT_CONNECTION_STATUS, EVENT_LOCAL_CHANGES } from '@y-sweet/client';
import { fromBase64 } from '@xyne/shared';
import { DYNAMIC_HEADERS_CHANGED_EVENT } from '../services/clients/dynamicHeaders';
import type { YSweetProvider } from '@y-sweet/client';
import { toast } from 'sonner';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { fetchTicketPerAttempt } from '../services/Canvas/canvasService';
import { canvasPrefetchService } from '../services/Canvas/canvasPrefetchService';
import { stopYjsProviderPermanently } from '../services/Canvas/yjsProviderTeardown';
import {
  openCanvasSession,
  withContentCipher,
  type CanvasSession,
} from '../services/Canvas/contentCipherSocket';
import { logger, Event } from '../utils/logger';
import { afterReturn, usePageCoverage } from './usePageCoverage';
import { isCanvasMigrating } from '@xyne/shared/zero/mutators';
import type { ReadonlyJSONValue } from '@rocicorp/zero';
import type { CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';

const COLLABORATION_COLORS = [
  '#E57373',
  '#F06292',
  '#BA68C8',
  '#9575CD',
  '#7986CB',
  '#64B5F6',
  '#4FC3F7',
  '#4DD0E1',
  '#4DB6AC',
  '#81C784',
  '#AED581',
  '#DCE775',
  '#FFD54F',
  '#FFB74D',
  '#FF8A65',
  '#A1887F',
] as const;

export function generateUserColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = userId.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % COLLABORATION_COLORS.length;
  return COLLABORATION_COLORS[index] ?? '#64B5F6';
}

export interface AwarenessUser {
  id: string;
  name: string;
  color: string;
}

export type CollaboratorInfo = AwarenessUser;

export interface CanvasYjsProviderOptions {
  canvasId: string;
  userId: string;
  userName: string;
  userColor?: string;
  channelId?: string | undefined;
  /** `canvases.content` of the row; undefined while it loads. */
  rowContent?: CanvasStoredContent | ReadonlyJSONValue | undefined;
}

export interface CanvasYjsProviderState {
  /** Canonical canvas id (a share link id resolves to it). */
  docId: string;
  /** The backend runs lazy migrations (from the `/canvas/open` reply). */
  migrationEnabled: boolean;
  doc: Y.Doc;
  awareness: Awareness | null;
  provider: YSweetProvider | null;
  fragment: Y.XmlFragment;
  collaborators: CollaboratorInfo[];
  connectionStatus: 'offline' | 'connecting' | 'error' | 'handshaking' | 'connected';
  hasLocalChanges: boolean;
  isReadOnly: boolean;
  /** Edit access from the token; isReadOnly is also true while the socket reconnects. */
  canEdit: boolean;
  connectionFailed: boolean;
  isReconnecting: boolean;
  reconnect: () => void;
}

export function useCanvasYjsProvider(options: CanvasYjsProviderOptions): CanvasYjsProviderState {
  const { canvasId, userId, userName, channelId, rowContent } = options;
  const userColor = options.userColor ?? generateUserColor(userId);
  const rowContentRef = useRef(rowContent);
  rowContentRef.current = rowContent;
  const legacySvOf = useCallback((): Uint8Array | undefined => {
    const row = rowContentRef.current;
    return isCanvasMigrating(row) ? fromBase64(row.legacySv) : undefined;
  }, []);

  const prefetchedCanvas = useMemo(() => {
    // A prefetched socket decrypts without the marker's state vector.
    const row = rowContentRef.current;
    const canvas =
      row === undefined || isCanvasMigrating(row)
        ? null
        : canvasPrefetchService.consumePrefetchedCanvas(canvasId);
    if (canvas) {
      logger.info(Event.CANVAS_OPENED_FROM_PREFETCH, { canvasId });
    } else {
      logger.info(Event.CANVAS_OPENED, { canvasId });
    }
    return canvas;
  }, [canvasId]);

  const doc = useMemo(() => prefetchedCanvas?.doc ?? new Y.Doc(), [prefetchedCanvas]);
  const fragment = useMemo(
    () => prefetchedCanvas?.fragment ?? doc.getXmlFragment('document-store'),
    [prefetchedCanvas, doc],
  );

  const providerRef = useRef<YSweetProvider | null>(prefetchedCanvas?.provider ?? null);
  const [awareness, setAwareness] = useState<Awareness | null>(
    prefetchedCanvas?.provider.awareness ?? null,
  );

  const prefetchedProviderDestroyedRef = useRef(false);

  useEffect(() => {
    return (): void => {
      doc.destroy();
    };
  }, [doc]);

  const hasConnectedOnceRef = useRef(false);
  const permanentlyStoppedRef = useRef(false);
  const lastNotificationStatusRef = useRef<string>('');
  const localChangesTimerRef = useRef<NodeJS.Timeout | null>(null);
  const hasLocalChangesRef = useRef(false);
  const errorCountRef = useRef(0);
  const latestSessionRef = useRef<CanvasSession | undefined>(undefined);
  const unusedSessionRef = useRef<CanvasSession | null>(null);
  const spentSessionRef = useRef<CanvasSession | null>(null);
  const permissionReadOnlyRef = useRef(false);

  const [collaborators, setCollaborators] = useState<CollaboratorInfo[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<
    'offline' | 'connecting' | 'error' | 'handshaking' | 'connected'
  >('offline');
  const [hasLocalChanges, setHasLocalChanges] = useState(false);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [reconnectNonce, setReconnectNonce] = useState(0);

  useEffect(() => {
    hasLocalChangesRef.current = hasLocalChanges;
  }, [hasLocalChanges]);

  // Present to the others only while the canvas is on screen: not under full-page search, as
  // leaving the canvas made the user, and present again once back on it.
  const pageCoverage = usePageCoverage();
  useEffect(() => {
    if (!awareness) return;

    const user = { id: userId, name: userName, color: userColor };
    // Back without a cursor, as on opening the canvas: the editor shows it again once it has focus.
    const present = (): void => {
      awareness.setLocalState({ ...(awareness.getLocalState() ?? {}), user });
    };
    if (pageCoverage.isCovered()) awareness.setLocalState(null);
    else present();
    const stopWatching = pageCoverage.subscribe(covered => {
      if (covered) awareness.setLocalState(null);
    });
    const stopReturning = afterReturn(pageCoverage, present);
    return (): void => {
      stopWatching();
      stopReturning();
    };
  }, [awareness, userId, userName, userColor, pageCoverage]);

  useEffect(() => {
    if (!awareness) return;

    const updateCollaborators = (): void => {
      const states = awareness.getStates();
      const userMap = new Map<string, CollaboratorInfo>();

      states.forEach((state: Record<string, unknown>, clientId: number) => {
        // Skip the local client (this user)
        const localClientId = awareness.clientID;
        if (typeof localClientId === 'number' && clientId === localClientId) {
          return;
        }

        const u = state['user'] as Partial<CollaboratorInfo> | undefined;
        const cursor = state['cursor'] as { name?: string; color?: string } | undefined;

        const id = u?.id as string;
        if (!id || typeof id !== 'string' || id.trim().length === 0) {
          return;
        }

        const name = (u?.name as string) || (cursor?.name as string) || 'Anonymous';
        const color = (u?.color as string) || (cursor?.color as string) || '#64B5F6';

        if (!userMap.has(id)) {
          userMap.set(id, { id, name, color });
        }
      });

      setCollaborators(Array.from(userMap.values()));
    };

    awareness.on('change', updateCollaborators);
    updateCollaborators();

    return (): void => {
      awareness.off('change', updateCollaborators);
    };
  }, [awareness, userId, doc.clientID]);

  // the key is fetched before the provider, for the offline cache. gcTime 0 drops the
  // CryptoKeys with the canvas.
  const {
    data: session,
    error: authError,
    refetch,
  } = useQuery<CanvasSession>({
    queryKey: ['ysweet-auth', canvasId, channelId],
    queryFn: () =>
      openCanvasSession({
        docId: canvasId,
        ...(channelId ? { channelId } : {}),
      }),
    initialData: () => prefetchedCanvas?.session,
    staleTime: 1000 * 60 * 50,
    gcTime: 0,
    retry: 3,
  });
  const authTokenData = session?.token;

  // Handle auth errors
  useEffect(() => {
    if (authError) {
      toast.error('Connection Failed', {
        description: 'Could not authorize collaboration access.',
      });
      if (providerRef.current) {
        stopYjsProviderPermanently(providerRef.current);
        providerRef.current = null;
        setAwareness(null);
      }
      setIsReadOnly(true);
      setIsReconnecting(false);
      setConnectionFailed(true);
      permanentlyStoppedRef.current = true;
    }
  }, [authError]);

  // Update read-only state when auth token changes. Only flip the visible
  // isReadOnly flag while a provider actually exists — otherwise a token
  // refresh that lands after the provider was torn down (e.g. by the
  // authError effect above) would make the editor look editable while
  // nothing is actually connected. permissionReadOnlyRef still always
  // updates so a freshly (re)created provider picks up the right value.
  useEffect(() => {
    if (authTokenData) {
      const readOnly = authTokenData.authorization === 'read-only';
      permissionReadOnlyRef.current = readOnly;
      // While reconnecting, stay read-only. The `connected` handler applies the ref.
      if (providerRef.current?.status === 'connected') {
        setIsReadOnly(readOnly);
      }
    }
  }, [authTokenData]);

  latestSessionRef.current = session;
  // Derived, not effect-driven state: gate on token presence, not on
  // docId === canvasId — a legacy share-link canvas (viewAccessId/
  // editAccessId in the URL) legitimately gets back a canonical docId that
  // differs from canvasId, and that canvas must still connect.
  const hasAuthToken = authTokenData !== undefined;
  useEffect(() => {
    if (
      authTokenData &&
      !providerRef.current &&
      hasConnectedOnceRef.current &&
      !permanentlyStoppedRef.current
    ) {
      setReconnectNonce(n => n + 1);
    }
  }, [authTokenData]);

  const getTicket = useCallback(async (): Promise<CanvasSession> => {
    const unused = unusedSessionRef.current;
    unusedSessionRef.current = null;
    if (unused) {
      spentSessionRef.current = unused;
      return unused;
    }
    if (errorCountRef.current >= 5) {
      throw new Error('Authentication retry limit reached');
    }
    try {
      const next = await openCanvasSession(
        {
          docId: canvasId,
          ...(channelId ? { channelId } : {}),
        },
        true,
      );
      permissionReadOnlyRef.current = next.token.authorization === 'read-only';
      return next;
    } catch (error) {
      // Access is gone: the open refetch fails too, and the authError effect stops the canvas.
      if (isAxiosError(error) && error.response?.status === 403) void refetch();
      throw error;
    }
  }, [canvasId, channelId, refetch]);

  useEffect(() => {
    if (prefetchedCanvas?.provider && !prefetchedProviderDestroyedRef.current) {
      const provider = prefetchedCanvas.provider;
      providerRef.current = provider;
      setAwareness(provider.awareness);

      if (prefetchedCanvas.isConnected) {
        setConnectionStatus('connected');
        hasConnectedOnceRef.current = true;
      }

      const handleConnectionStatus = (
        status: 'offline' | 'connecting' | 'error' | 'handshaking' | 'connected',
      ): void => {
        setConnectionStatus(status);

        if (status === 'connected') {
          errorCountRef.current = 0;
          setIsReadOnly(permissionReadOnlyRef.current);
          setIsReconnecting(false);
          if (!hasConnectedOnceRef.current) {
            hasConnectedOnceRef.current = true;
            lastNotificationStatusRef.current = status;
            logger.info(Event.CANVAS_CONNECTION_ESTABLISHED, { canvasId, fromPrefetch: true });
          }
        } else if (status === 'error') {
          errorCountRef.current += 1;
          setIsReadOnly(true);
          logger.error(Event.CANVAS_CONNECTION_ERROR, {
            canvasId,
            errorCount: errorCountRef.current,
            fromPrefetch: true,
          });
          if (errorCountRef.current >= 5) {
            stopYjsProviderPermanently(provider);
            providerRef.current = null;
            setAwareness(null);
            setConnectionFailed(true);
            setIsReconnecting(false);
            permanentlyStoppedRef.current = true;
            prefetchedProviderDestroyedRef.current = true;
          }
          if (lastNotificationStatusRef.current !== 'error') {
            lastNotificationStatusRef.current = 'error';
            if (isCanvasMigrating(rowContentRef.current)) {
              toast.info('Preparing canvas…');
            } else {
              toast.warning('Connection Issue', {
                description: 'Try refreshing the page.',
              });
            }
          }
        } else if (status === 'offline' && lastNotificationStatusRef.current === 'connected') {
          setIsReadOnly(true);
          lastNotificationStatusRef.current = 'offline';
          toast.info('Working Offline', {
            description: 'Try refreshing the page.',
          });
        }
      };

      provider.on(EVENT_CONNECTION_STATUS, handleConnectionStatus);

      const handleLocalChanges = (hasChanges: boolean): void => {
        if (localChangesTimerRef.current) {
          clearTimeout(localChangesTimerRef.current);
        }

        if (hasChanges) {
          setHasLocalChanges(true);
        } else {
          localChangesTimerRef.current = setTimeout(() => {
            setHasLocalChanges(false);
          }, 2000);
        }
      };

      provider.on(EVENT_LOCAL_CHANGES, handleLocalChanges);

      return (): void => {
        provider.off(EVENT_CONNECTION_STATUS, handleConnectionStatus);
        provider.off(EVENT_LOCAL_CHANGES, handleLocalChanges);

        if (localChangesTimerRef.current) {
          clearTimeout(localChangesTimerRef.current);
        }

        const hasUnsavedChanges = hasLocalChangesRef.current;
        if (hasUnsavedChanges) {
          toast.warning('Unsaved Changes', {
            description: 'Some changes may not have been saved',
          });
        }

        stopYjsProviderPermanently(provider);
        prefetchedCanvas.forget();
        providerRef.current = null;
        setAwareness(null);
      };
    }

    if (!hasAuthToken || !latestSessionRef.current) return;
    const firstSession = latestSessionRef.current;

    const actualDocId = firstSession.token.docId || canvasId;

    errorCountRef.current = 0;
    setConnectionFailed(false);

    // The ticket that came with the key is used by the first attempt only (it expires in 30 s).
    unusedSessionRef.current = firstSession === spentSessionRef.current ? null : firstSession;
    const encryption = withContentCipher(getTicket, legacySvOf);
    const offlineKey = firstSession.keys?.offline;
    const provider = createYjsProvider(doc, actualDocId, encryption.getAuthToken, {
      ...(offlineKey ? { offlineSupport: { key: offlineKey } } : {}),
      warnOnClose: true,
      showDebuggerLink: false,
      connect: true,
      WebSocketPolyfill: encryption.WebSocketPolyfill,
    });
    fetchTicketPerAttempt(provider);

    providerRef.current = provider;
    setAwareness(provider.awareness);

    const handleConnectionStatus = (
      status: 'offline' | 'connecting' | 'error' | 'handshaking' | 'connected',
    ): void => {
      setConnectionStatus(status);

      if (status === 'connected') {
        errorCountRef.current = 0;
        setIsReadOnly(permissionReadOnlyRef.current);
        setIsReconnecting(false);
        if (!hasConnectedOnceRef.current) {
          hasConnectedOnceRef.current = true;
          lastNotificationStatusRef.current = status;
          logger.info(Event.CANVAS_CONNECTION_ESTABLISHED, { canvasId, fromPrefetch: false });
        }
      } else if (status === 'error') {
        errorCountRef.current += 1;
        setIsReadOnly(true);
        logger.error(Event.CANVAS_CONNECTION_ERROR, {
          canvasId,
          errorCount: errorCountRef.current,
          fromPrefetch: false,
        });
        if (errorCountRef.current >= 5) {
          stopYjsProviderPermanently(provider);
          providerRef.current = null;
          setAwareness(null);
          setConnectionFailed(true);
          setIsReconnecting(false);
          permanentlyStoppedRef.current = true;
        }
        // The migration closes every socket of the doc on purpose: say so instead of an error.
        if (lastNotificationStatusRef.current !== 'error') {
          lastNotificationStatusRef.current = 'error';
          if (isCanvasMigrating(rowContentRef.current)) {
            toast.info('Preparing canvas…');
          } else {
            toast.warning('Connection Issue', {
              description: 'Try refreshing the page.',
            });
          }
        }
      } else if (status === 'offline' && lastNotificationStatusRef.current === 'connected') {
        setIsReadOnly(true);
        lastNotificationStatusRef.current = 'offline';
        toast.info('Working Offline', {
          description: 'Try refreshing the page.',
        });
      }
    };

    provider.on(EVENT_CONNECTION_STATUS, handleConnectionStatus);

    const handleLocalChanges = (hasChanges: boolean): void => {
      if (localChangesTimerRef.current) {
        clearTimeout(localChangesTimerRef.current);
      }

      if (hasChanges) {
        setHasLocalChanges(true);
      } else {
        localChangesTimerRef.current = setTimeout(() => {
          setHasLocalChanges(false);
        }, 1000);
      }
    };

    provider.on(EVENT_LOCAL_CHANGES, handleLocalChanges);

    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (hasLocalChangesRef.current) {
        event.preventDefault();
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);

    return (): void => {
      window.removeEventListener('beforeunload', handleBeforeUnload);

      if (localChangesTimerRef.current) {
        clearTimeout(localChangesTimerRef.current);
      }

      if (providerRef.current) {
        providerRef.current.off(EVENT_CONNECTION_STATUS, handleConnectionStatus);
        providerRef.current.off(EVENT_LOCAL_CHANGES, handleLocalChanges);

        stopYjsProviderPermanently(providerRef.current);
        providerRef.current = null;
      }
      encryption.forget();

      setAwareness(null);
    };
  }, [doc, canvasId, hasAuthToken, getTicket, legacySvOf, reconnectNonce]);

  const reconnect = useCallback((): void => {
    if (isReconnecting) return;
    errorCountRef.current = 0;
    lastNotificationStatusRef.current = '';
    permanentlyStoppedRef.current = false;
    setConnectionFailed(false);
    setIsReconnecting(true);
    void refetch().then(() => {
      setReconnectNonce(n => n + 1);
    });
  }, [refetch, isReconnecting]);

  useEffect(() => {
    const handleDynamicHeadersChanged = (): void => {
      const provider = providerRef.current;
      if (!provider) return;
      provider.disconnect();
      void provider.connect();
    };
    window.addEventListener(DYNAMIC_HEADERS_CHANGED_EVENT, handleDynamicHeadersChanged);
    return (): void => {
      window.removeEventListener(DYNAMIC_HEADERS_CHANGED_EVENT, handleDynamicHeadersChanged);
    };
  }, []);

  return {
    docId: authTokenData?.docId || canvasId,
    migrationEnabled: session?.migrationEnabled ?? false,
    doc,
    awareness,
    provider: providerRef.current,
    fragment,
    collaborators,
    connectionStatus,
    hasLocalChanges,
    isReadOnly,
    canEdit: !!authTokenData && authTokenData.authorization !== 'read-only',
    connectionFailed,
    isReconnecting,
    reconnect,
  };
}
