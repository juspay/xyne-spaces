import { lazyComponent } from '../../../utils/lazyComponent';

export const ReactArtifactView = lazyComponent(async () => ({
  // Disabled (Artifact apps): was './ReactArtifactView'
  default: (await import('./ReactArtifactDisabled')).ReactArtifactView,
}));

export const ARTIFACT_APPS_ON = false;
