import { SudoQuery } from 'sudo-query';
import { logger } from '@/utils/logger';
import { redactSensitiveUrl } from '@/utils/redact';
import { config } from '@/config/env';

interface SudoQueryUser {
  id: string;
  name?: string;
  email?: string;
}

type JSONSerializable =
  | string
  | number
  | boolean
  | null
  | JSONSerializable[]
  | { [key: string]: JSONSerializable };
type EventProperties = Record<string, JSONSerializable>;

/** Search words can name a person or their condition: they never leave for sudo-query, whatever a client sends. */
const SEARCH_TEXT_KEYS = new Set(['query', 'queryText', 'query_text', 'searchQuery']);

class SudoQueryService {
  private isInitialized = false;

  initialize(): void {
    if (this.isInitialized) {
      return;
    }

    const token = config.sudoQueryToken;

    if (!token || token.trim() === '') {
      logger.warn('[SudoQuery] No token found in env, skipping initialization');
      return;
    }

    try {
      SudoQuery.init({
        token,
        flushInterval: 5000,
        batchSize: 10,
      });

      this.isInitialized = true;
      logger.info('[SudoQuery] Initialized successfully');
    } catch (error) {
      logger.error('[SudoQuery] Init failed:', error);
      this.isInitialized = false;
    }
  }

  identify(user: SudoQueryUser): void {
    if (!this.isInitialized) {
      this.initialize();
    }

    if (!this.isInitialized || !user?.id) {
      logger.warn('[SudoQuery] Identify skipped - not initialized or no user id');
      return;
    }

    try {
      SudoQuery.setUser(user.id);

      if (user.email) {
        SudoQuery.setSuperProperty('email', user.email);
      }
      if (user.name) {
        SudoQuery.setSuperProperty('name', user.name);
      }
    } catch (error) {
      logger.error('[SudoQuery] Identify failed:', error);
    }
  }

  track(eventName: string, properties?: EventProperties): void {
    if (!this.isInitialized) {
      logger.error('[SudoQuery] Track not initialized');
      return;
    }

    try {
      const safe = Object.entries(properties || {})
        .filter(([key]) => !SEARCH_TEXT_KEYS.has(key))
        // A page address can carry them too (a shared search link opened in the desktop app).
        .map(([key, value]) => [key, typeof value === 'string' ? redactSensitiveUrl(value) : value]);
      SudoQuery.track(eventName, Object.fromEntries(safe));
    } catch (error) {
      logger.error('[SudoQuery] Track failed:', error);
    }
  }

  async flush(): Promise<void> {
    if (!this.isInitialized) {
      return;
    }

    try {
      await SudoQuery.flush();
    } catch (error) {
      logger.error('[SudoQuery] Flush failed:', error);
    }
  }
}

export const sudoQueryService = new SudoQueryService();

export type { SudoQueryUser, EventProperties };