import { AdapterFactory } from '../../core/adapterFactory';
import { ExternalSourcePlatform } from '../../core/types';
import { OzonetelAuthenticator } from '@/auth/core/external/ozonetelAuthenticator';
import { OzonetelFlow } from './flow';
import { OzonetelPostprocessor } from './postprocessor';
import { OzonetelRefetch } from './refetch';
import { OzonetelTransformer } from './transformer';

export const ozonetelAdapter = AdapterFactory.create(
  ExternalSourcePlatform.OZONETEL,
  new OzonetelAuthenticator(),
  new OzonetelTransformer(),
  new OzonetelFlow(),
  new OzonetelPostprocessor(),
  new OzonetelRefetch(),
);

export { OzonetelAuthenticator } from '@/auth/core/external/ozonetelAuthenticator';
export { OzonetelFlow } from './flow';
export { OzonetelPostprocessor } from './postprocessor';
export { OzonetelRefetch } from './refetch';
export { OzonetelTransformer } from './transformer';
export * from './types';
