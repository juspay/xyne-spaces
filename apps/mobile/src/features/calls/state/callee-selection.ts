import { observable, type Observable } from '@legendapp/state';

import {
  createPeopleSelection,
  type PeopleSelection,
} from '@/src/features/people-picker/state/people-selection';

import type { CallableChannel } from '../components/channel-row';

/** Who a flow has picked: people, and at most one channel. */
export type CalleeSelection = {
  readonly people: PeopleSelection;
  readonly channel$: Observable<CallableChannel | null>;
  /** Picks a channel, or puts it back if it was the one picked. */
  toggleChannel: (channel: CallableChannel) => void;
  reset: () => void;
};

export function createCalleeSelection(): CalleeSelection {
  const people = createPeopleSelection();
  const channel$ = observable<CallableChannel | null>(null);
  return {
    people,
    channel$,
    toggleChannel: (channel): void =>
      channel$.set(current => (current?.id === channel.id ? null : channel)),
    reset: (): void => {
      people.reset();
      channel$.set(null);
    },
  };
}

/**
 * The picks on the New call screen, for its rows and its recents to share.
 * One flow at a time; the screen empties it as it closes.
 */
export const newCallSelection = createCalleeSelection();

/**
 * Who a scheduled call invites, shared by the Schedule screen and its picker.
 * The flow's layout empties it as the flow closes; the picker only edits it.
 */
export const scheduleSelection = createCalleeSelection();

export const resetScheduleInvitees = (): void => scheduleSelection.reset();
