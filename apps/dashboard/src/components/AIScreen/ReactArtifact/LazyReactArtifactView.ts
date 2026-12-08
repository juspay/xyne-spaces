import { lazyComponent } from '../../../utils/lazyComponent';

export const ReactArtifactView = lazyComponent(async () => ({
  default: (await import('./ReactArtifactView')).ReactArtifactView,
}));
