import { Event } from '@xyne/shared/logger';

import type { logger } from '@/src/utils/logger';

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export const backNavigationFields = (
  channelId: string,
  toRoute: unknown,
  latencyMs: number,
): Record<string, unknown> => ({
  from_route: `conversation/${channelId}`,
  to_route: toRoute,
  latency_ms: Math.round(latencyMs),
  stage: 'back_navigation',
});

/**
 * V2's `LOTUS_TAB_SWITCH` for the channel screen's own back (the system back): the time from
 * the press until the screen behind painted. Returns the call that starts the paint wait; make
 * it right after navigating. The header logs its own back press, so the two never both fire.
 */
export const trackBackNavigation = (channelId: string, toRoute: unknown): (() => void) => {
  const start = now();
  return (): void => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        try {
          // Loaded on first use so node tests can import the fields above.
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const log = (require('@/src/utils/logger') as { logger: typeof logger }).logger;
          log.info(Event.LOTUS_TAB_SWITCH, backNavigationFields(channelId, toRoute, now() - start));
        } catch {
          // Telemetry must never break navigation.
        }
      });
    });
  };
};
