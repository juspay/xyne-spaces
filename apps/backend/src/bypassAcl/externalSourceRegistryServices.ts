import { asSystem } from './base';
import { registerAllExternalSources } from '@/integrations/core/externalSourceRegistry';

/** Server start: registers every active external source, in every workspace, as a bot. No tenant context exists yet. */
export function registerAllExternalSourcesForEveryWorkspace(): Promise<void> {
  return asSystem(
    ['ExternalSource'],
    'server start: registers every active external source in every workspace as a bot; no tenant context exists yet',
    () => registerAllExternalSources(),
  );
}
