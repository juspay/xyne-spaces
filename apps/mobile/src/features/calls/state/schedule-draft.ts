import { observable } from '@legendapp/state';

import type { CallableChannel } from '../components/channel-row';
import type { Recurrence } from '../model/recurrence';
import { scheduleSelection } from './callee-selection';

/**
 * The parts of the Schedule form picked on screens of their own: how it
 * repeats, and the channel its updates go to. The form reads them; the flow's
 * layout empties them, with the invite list, as the flow closes.
 */
export const scheduleDraft = {
  repeat$: observable<Recurrence | null>(null),
  updatesChannel$: observable<CallableChannel | null>(null),
};

/** Empties everything the Schedule flow has picked. */
export function resetScheduleFlow(): void {
  scheduleSelection.reset();
  scheduleDraft.repeat$.set(null);
  scheduleDraft.updatesChannel$.set(null);
}
