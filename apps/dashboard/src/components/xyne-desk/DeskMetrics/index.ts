import { lazyComponent } from '../../../utils/lazyComponent';

export const DeskMetricsDashboard = lazyComponent(async () => ({
  default: (await import('./DeskMetricsDashboard')).DeskMetricsDashboard,
}));
export type { DeskMetricsDashboardProps } from './DeskMetricsDashboard';
