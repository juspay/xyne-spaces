import { asSystem } from './base';
import { pubSubWatchService } from '@/pubsub';

/**
 * Scheduled watch renewal (Gmail, Google and Microsoft calendars): finds every subscription about
 * to expire, in every workspace, and renews it. Runs as a repeatable queue job and once at boot,
 * with no tenant context.
 */
export function renewExpiringWatchesForEveryWorkspace(
  providerType: string,
  withinMs: number,
): Promise<{ renewed: number; failed: number; deactivated: number }> {
  return asSystem(
    ['ExternalSource'],
    'watch renewal job: finds and renews expiring push subscriptions across every workspace; runs from a queue with no tenant context',
    () => pubSubWatchService.renewAllExpiring(providerType, withinMs),
  );
}
