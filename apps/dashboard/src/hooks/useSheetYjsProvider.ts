import { useCallback, useEffect, useMemo, useState } from 'react';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { createYjsProvider, EVENT_CONNECTION_STATUS, type YSweetProvider } from '@y-sweet/client';
import { fetchTicketPerAttempt } from '../services/Canvas/canvasService';
import { withContentCipher, type CanvasSession } from '../services/Canvas/contentCipherSocket';
import { openSheetSession } from '../services/Canvas/sheetService';
import { stopYjsProviderPermanently } from '../services/Canvas/yjsProviderTeardown';
import { generateUserColor, type CollaboratorInfo } from './useCanvasYjsProvider';

type ConnectionStatus = 'offline' | 'connecting' | 'error' | 'handshaking' | 'connected';

export interface SheetYjsProviderState {
  doc: Y.Doc;
  awareness: Awareness | null;
  provider: YSweetProvider | null;
  collaborators: CollaboratorInfo[];
  connectionStatus: ConnectionStatus;
  isReadOnly: boolean;
  connectionFailed: boolean;
  isReconnecting: boolean;
  reconnect: () => void;
}

const MAX_ERRORS = 5;

/** A sheet's Y-Sweet socket: every ticket and its key come from `POST /api/sheets/open`. */
export function useSheetYjsProvider({
  sheetId,
  userId,
  userName,
}: {
  sheetId: string;
  userId: string;
  userName: string;
}): SheetYjsProviderState {
  // One doc per hook: the caller remounts it for another sheet.
  const doc = useMemo(() => new Y.Doc(), []);
  useEffect(() => (): void => doc.destroy(), [doc]);

  const [provider, setProvider] = useState<YSweetProvider | null>(null);
  const [collaborators, setCollaborators] = useState<CollaboratorInfo[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('offline');
  const [isReadOnly, setIsReadOnly] = useState(true);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let current: YSweetProvider | null = null;
    let forget = (): void => {};
    let readOnly = true;
    let errors = 0;
    const fail = (): void => {
      setConnectionFailed(true);
      setIsReconnecting(false);
    };
    const open = async (): Promise<CanvasSession> => {
      const session = await openSheetSession({ sheetId });
      readOnly = session.token.authorization === 'read-only';
      return session;
    };

    void open().then(first => {
      if (cancelled) return;
      // The first ticket goes to the first socket. It is single use and lives 30 s.
      let unused: CanvasSession | null = first;
      const encryption = withContentCipher(
        async () => {
          const session = unused ?? (await open());
          unused = null;
          return session;
        },
        () => undefined,
      );
      forget = encryption.forget;
      const p = createYjsProvider(doc, first.token.docId, encryption.getAuthToken, {
        warnOnClose: true,
        showDebuggerLink: false,
        connect: true,
        WebSocketPolyfill: encryption.WebSocketPolyfill,
      });
      fetchTicketPerAttempt(p);
      p.on(EVENT_CONNECTION_STATUS, (status: ConnectionStatus) => {
        setConnectionStatus(status);
        if (status === 'connected') {
          errors = 0;
          setIsReadOnly(readOnly);
          setIsReconnecting(false);
        } else if (status === 'error' || status === 'offline') {
          setIsReadOnly(true);
          if (status === 'error' && ++errors >= MAX_ERRORS) {
            stopYjsProviderPermanently(p);
            fail();
          }
        }
      });
      current = p;
      setProvider(p);
    }, fail);

    return (): void => {
      cancelled = true;
      if (current) stopYjsProviderPermanently(current);
      forget();
      setProvider(null);
    };
  }, [doc, sheetId, attempt]);

  const awareness = provider?.awareness ?? null;
  useEffect(() => {
    if (!awareness) return;
    const user = { id: userId, name: userName, color: generateUserColor(userId) };
    awareness.setLocalState({ ...(awareness.getLocalState() ?? {}), user });
  }, [awareness, userId, userName]);
  useEffect(() => {
    if (!awareness) return;
    const update = (): void => {
      const byId = new Map<string, CollaboratorInfo>();
      awareness.getStates().forEach((state, clientId) => {
        const u = (state as { user?: Partial<CollaboratorInfo> }).user;
        if (clientId === awareness.clientID || !u?.id || byId.has(u.id)) return;
        byId.set(u.id, { id: u.id, name: u.name || 'Anonymous', color: u.color || '#64B5F6' });
      });
      setCollaborators([...byId.values()]);
    };
    awareness.on('change', update);
    update();
    return (): void => awareness.off('change', update);
  }, [awareness]);

  const reconnect = useCallback((): void => {
    setConnectionFailed(false);
    setIsReconnecting(true);
    setAttempt(n => n + 1);
  }, []);

  return {
    doc,
    awareness,
    provider,
    collaborators,
    connectionStatus,
    isReadOnly,
    connectionFailed,
    isReconnecting,
    reconnect,
  };
}
