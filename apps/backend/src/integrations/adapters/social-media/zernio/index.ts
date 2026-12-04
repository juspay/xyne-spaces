import { AdapterFactory } from '@/integrations/core/adapterFactory';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { MetaPostprocessor } from '../shared/metaPostprocessor';
import { ZernioFlow } from './flow';
import { ZernioReplySender } from './replySender';
import { ZernioTransformer } from './transformer';

/**
 * Facebook Pages and Instagram accounts connected through Zernio (Zernio's approved Meta app),
 * stored as sources named `zernio-{accountId}`. They keep sourceType 'facebook' | 'instagram', so
 * only ingestion and replies differ from the Meta adapters. Ingestion pulls from Zernio's API
 * (zernioPollWorker, and the desk's Fetch); nothing has to reach us from outside.
 */
const zernioFlow = new ZernioFlow();

export const zernioAdapter = AdapterFactory.create(
  ExternalSourcePlatform.ZERNIO,
  undefined, // no inbound webhook yet: /external-source-sync/zernio/ingest answers 401
  new ZernioTransformer(),
  zernioFlow,
  new MetaPostprocessor('[ZernioPostprocessor]'),
  undefined, // no refetcher: the desk's Fetch goes through socialMediaService.syncSource → the poller
  undefined, // no mailReplySender
  new ZernioReplySender(),
);

// The flow knows whether the poll that ran read its whole window; the cursor write must respect that.
zernioAdapter.resolveNextCursor = (source, syncStartedAt) => zernioFlow.resolveNextCursor(source, syncStartedAt);
