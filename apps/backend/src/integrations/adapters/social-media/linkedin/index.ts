import { AdapterFactory } from '@/integrations/core/adapterFactory';
import { ExternalSourcePlatform, type PostprocessContext } from '@/integrations/core/types';
import { MetaPostprocessor } from '../shared/metaPostprocessor';
import { linkedInFlow } from './flow';
import { LinkedInReplySender } from './replySender';
import { LinkedInTransformer } from './transformer';

class LinkedInPostprocessor extends MetaPostprocessor {
  async process(context: PostprocessContext): Promise<void> {
    // Polling re-reads overlap windows; the already-ingested path passes no isNew and must not reopen tickets.
    if (context.isNew === undefined) return;
    await super.process(context);
  }
}

export const linkedInAdapter = AdapterFactory.createPolling(
  ExternalSourcePlatform.LINKEDIN,
  new LinkedInTransformer(),
  linkedInFlow,
  new LinkedInPostprocessor('[LinkedInPostprocessor]'),
  new LinkedInReplySender(),
);

linkedInAdapter.resolveNextCursor = (source, syncStartedAt) => linkedInFlow.resolveNextCursor(source, syncStartedAt);

export { LinkedInFlow } from './flow';
export { LinkedInTransformer } from './transformer';
export { LinkedInReplySender } from './replySender';
