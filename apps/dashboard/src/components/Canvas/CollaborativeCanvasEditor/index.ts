import { lazyComponent } from '../../../utils/lazyComponent';

export const CollaborativeCanvasEditor = lazyComponent(async () => ({
  default: (await import('./CollaborativeCanvasEditor')).CollaborativeCanvasEditor,
}));
