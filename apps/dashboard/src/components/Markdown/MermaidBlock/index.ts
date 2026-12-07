import { lazyComponent } from '../../../utils/lazyComponent';

export const MermaidBlock = lazyComponent(async () => ({
  default: (await import('./MermaidBlock')).MermaidBlock,
}));
export type { MermaidBlockProps, ViewMode } from './MermaidBlock.types';
