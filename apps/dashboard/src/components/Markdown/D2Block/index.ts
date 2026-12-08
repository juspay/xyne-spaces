import { lazyComponent } from '../../../utils/lazyComponent';

export const D2Block = lazyComponent(async () => ({
  default: (await import('./D2Block')).D2Block,
}));
export type { D2BlockProps, ViewMode } from './D2Block.types';
