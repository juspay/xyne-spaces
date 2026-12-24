import { lazyComponent } from '../../../utils/lazyComponent';

export const ReactArtifactDialog = lazyComponent(async () => ({
  default: (await import('./ReactArtifactDialog')).ReactArtifactDialog,
}));
