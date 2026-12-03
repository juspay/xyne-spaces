import * as Y from 'yjs';
import { createYjsProvider, EVENT_CONNECTION_STATUS } from '@y-sweet/client';
import type { YSweetProvider } from '@y-sweet/client';
import { fetchTicketPerAttempt } from './canvasService';
import { logger, Event } from '../../utils/logger';
import { stopYjsProviderPermanently } from './yjsProviderTeardown';
import { openCanvasSession, withContentCipher, type CanvasSession } from './contentCipherSocket';

interface PrefetchedCanvas {
  /** Drops this provider's hold on the canvas key. */
  forget: () => void;
  /** The session this provider opened, so the editor that adopts it opens none. */
  session: CanvasSession;
  doc: Y.Doc;
  provider: YSweetProvider;
  fragment: Y.XmlFragment;
  timestamp: number;
  expiry: ReturnType<typeof setTimeout>;
  isConnected: boolean;
  errorCount: number;
}

class CanvasPrefetchService {
  private prefetchedCanvases = new Map<string, PrefetchedCanvas>();
  private readonly CACHE_TTL_MS = 60 * 1000;
  private readonly MAX_PREFETCH_COUNT = 10; // Limit memory usage

  // Canvases that just hit the 5-error cutoff, keyed by when that happened, so a
  // repeat hover does not start a new 5-retry cycle right away.
  private recentlyFailedCanvases = new Map<string, number>();
  private readonly FAILURE_COOLDOWN_MS = 30 * 1000; // 30 seconds

  async prefetchCanvas(
    canvasId: string,
    options?: {
      channelId?: string;
      title?: string;
    },
  ): Promise<void> {
    const lastFailure = this.recentlyFailedCanvases.get(canvasId);
    if (lastFailure !== undefined) {
      if (Date.now() - lastFailure < this.FAILURE_COOLDOWN_MS) {
        return;
      }
      this.recentlyFailedCanvases.delete(canvasId);
    }

    if (this.prefetchedCanvases.has(canvasId)) {
      return;
    }

    if (this.prefetchedCanvases.size >= this.MAX_PREFETCH_COUNT) {
      this.evictOldest();
    }

    try {
      const request = {
        docId: canvasId,
        ...(options?.channelId ? { channelId: options.channelId } : {}),
      };
      // The first ticket comes with the key, which the offline cache needs before the provider.
      let unused: CanvasSession | null = await openCanvasSession({
        ...request,
        ...(options?.title ? { title: options.title } : {}),
      });
      const firstSession = unused;
      const { token: authToken, keys } = unused;

      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment('document-store');
      const actualDocId = authToken.docId || canvasId;

      let connectionResolve: (() => void) | null = null;
      const connectionPromise = new Promise<void>(resolve => {
        connectionResolve = resolve;
      });

      let syncResolve: (() => void) | null = null;
      const syncPromise = new Promise<void>(resolve => {
        syncResolve = resolve;
      });

      const encryption = withContentCipher(
        () => {
          const session = unused;
          unused = null;
          return session ? Promise.resolve(session) : openCanvasSession(request, undefined, true);
        },
        () => undefined,
      );

      const provider = createYjsProvider(doc, actualDocId, encryption.getAuthToken, {
        ...(keys ? { offlineSupport: { key: keys.offline } } : {}),
        warnOnClose: false,
        showDebuggerLink: false,
        connect: true,
        WebSocketPolyfill: encryption.WebSocketPolyfill,
      });
      fetchTicketPerAttempt(provider);

      const prefetchedCanvas: PrefetchedCanvas = {
        forget: encryption.forget,
        session: firstSession,
        doc,
        provider,
        fragment,
        timestamp: Date.now(),
        expiry: setTimeout(() => this.cleanup(canvasId), this.CACHE_TTL_MS),
        isConnected: false,
        errorCount: 0,
      };

      const handleConnectionStatus = (
        status: 'offline' | 'connecting' | 'error' | 'handshaking' | 'connected',
      ): void => {
        if (status === 'connected') {
          prefetchedCanvas.isConnected = true;
          if (connectionResolve) {
            connectionResolve();
            connectionResolve = null;
          }
        }
      };

      const handlePersistentStatus = (
        status: 'offline' | 'connecting' | 'error' | 'handshaking' | 'connected',
      ): void => {
        if (status === 'connected') {
          prefetchedCanvas.errorCount = 0;
          this.recentlyFailedCanvases.delete(canvasId);
        } else if (status === 'error') {
          prefetchedCanvas.errorCount += 1;
          if (prefetchedCanvas.errorCount >= 5) {
            provider.off(EVENT_CONNECTION_STATUS, handlePersistentStatus);
            this.recentlyFailedCanvases.set(canvasId, Date.now());
            this.cleanup(canvasId);
          }
        }
      };

      let hasReceivedSync = false;
      const handleSync = (): void => {
        if (!hasReceivedSync && prefetchedCanvas.isConnected) {
          hasReceivedSync = true;
          logger.info(Event.CANVAS_SYNC_COMPLETE, { canvasId });
          if (syncResolve) {
            syncResolve();
            syncResolve = null;
          }
          doc.off('update', handleSync);
        }
      };

      doc.on('update', handleSync);
      provider.on(EVENT_CONNECTION_STATUS, handleConnectionStatus);
      provider.on(EVENT_CONNECTION_STATUS, handlePersistentStatus);

      const cleanupListeners = (): void => {
        doc.off('update', handleSync);
        provider.off(EVENT_CONNECTION_STATUS, handleConnectionStatus);
      };

      this.prefetchedCanvases.set(canvasId, prefetchedCanvas);

      const PREFETCH_TIMEOUT_MS = 5000;
      let timeoutId: NodeJS.Timeout | null = null;

      const cleanup = (): void => {
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        cleanupListeners();
      };

      const timeoutPromise = new Promise<'timeout'>(resolve => {
        timeoutId = setTimeout(() => {
          resolve('timeout');
        }, PREFETCH_TIMEOUT_MS);
      });

      try {
        const result = await Promise.race([
          Promise.all([connectionPromise, syncPromise]).then(() => 'success' as const),
          connectionPromise.then(
            () =>
              new Promise<'content-ready'>(resolve => {
                setTimeout(() => {
                  if (fragment.length > 0 || doc.store.clients.size > 0) {
                    resolve('content-ready');
                  }
                }, 100);
              }),
          ),
          timeoutPromise,
        ]);

        cleanup();

        if (result === 'timeout') {
          logger.warn(Event.CANVAS_PREFETCH_TIMEOUT, { canvasId });
        }
      } catch (innerError) {
        cleanup();
        throw innerError;
      }
    } catch (error) {
      logger.error(Event.CANVAS_PREFETCH_FAILED, {
        canvasId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      this.recentlyFailedCanvases.set(canvasId, Date.now());
      this.cleanup(canvasId);
    }
  }

  isPrefetched(canvasId: string): boolean {
    return this.prefetchedCanvases.has(canvasId);
  }

  consumePrefetchedCanvas(canvasId: string): PrefetchedCanvas | null {
    const canvas = this.prefetchedCanvases.get(canvasId);
    if (!canvas) return null;
    clearTimeout(canvas.expiry);
    this.prefetchedCanvases.delete(canvasId);
    return canvas;
  }

  private cleanup(canvasId: string): void {
    const canvas = this.prefetchedCanvases.get(canvasId);
    if (canvas) {
      clearTimeout(canvas.expiry);
      try {
        stopYjsProviderPermanently(canvas.provider);
      } catch (error) {
        logger.error(Event.FRONTEND_ERROR, {
          type: 'migrated_console_error',
          message: String('Error destroying prefetched provider:'),
          error: error,
        });
      }
      // The doc was never handed to an editor (consumePrefetchedCanvas removes it from the
      // map first), so nothing else holds it. Destroy it to free its store and listeners.
      try {
        canvas.doc.destroy();
      } catch (error) {
        logger.error(Event.FRONTEND_ERROR, {
          type: 'migrated_console_error',
          message: String('Error destroying prefetched Y.Doc:'),
          error: error,
        });
      }
      canvas.forget();
      this.prefetchedCanvases.delete(canvasId);
    }
  }

  private evictOldest(): void {
    let oldestId: string | null = null;
    let oldestTimestamp = Infinity;

    for (const [id, canvas] of this.prefetchedCanvases.entries()) {
      if (canvas.timestamp < oldestTimestamp) {
        oldestTimestamp = canvas.timestamp;
        oldestId = id;
      }
    }

    if (oldestId) {
      this.cleanup(oldestId);
    }
  }
}

// the cookie-keyed y-sweet cache is gone. Clear what it left, once per browser.
function clearOldOfflineCache(): void {
  try {
    if (typeof indexedDB === 'undefined' || localStorage.getItem('ysweet-offline-v2')) return;
    document.cookie = 'YSWEET_OFFLINE_KEY=; Max-Age=0; path=/';
    void (indexedDB.databases ? indexedDB.databases() : Promise.resolve([]))
      .then(dbs => {
        for (const { name } of dbs)
          if (name?.startsWith('y-sweet-') && !name.startsWith('y-sweet-v2-'))
            indexedDB.deleteDatabase(name);
        localStorage.setItem('ysweet-offline-v2', '1');
      })
      .catch(() => undefined);
  } catch {
    // Storage blocked: nothing to clear.
  }
}
clearOldOfflineCache();

export const canvasPrefetchService = new CanvasPrefetchService();
