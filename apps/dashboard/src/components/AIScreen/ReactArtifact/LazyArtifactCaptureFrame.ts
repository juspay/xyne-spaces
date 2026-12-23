import { lazyComponent } from '../../../utils/lazyComponent';

export const ArtifactCaptureFrame = lazyComponent(async () => ({
  default: (await import('./ArtifactCaptureFrame')).ArtifactCaptureFrame,
}));
