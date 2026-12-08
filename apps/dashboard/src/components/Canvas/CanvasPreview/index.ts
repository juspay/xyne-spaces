import { lazyComponent } from '../../../utils/lazyComponent';

export const CanvasPreview = lazyComponent(async () => ({
  default: (await import('./CanvasPreview')).CanvasPreview,
}));
