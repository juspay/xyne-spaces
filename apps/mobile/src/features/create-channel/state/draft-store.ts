import { batch, observable } from '@legendapp/state';

// The store alone, not the feature's index: that brings its screens along.
import { createPeopleSelection } from '@/src/features/people-picker/state/people-selection';

import type { ChannelVisibility } from '../model/channel-fields';

type CreateChannelDraft = {
  name: string;
  description: string;
  tags: string[];
  /** Chosen in the project tray. `null` until then: the default stands. */
  projectId: string | null;
  /** Chosen with the radios. `null` until then: the smart default stands. */
  visibility: ChannelVisibility | null;
};

function emptyDraft(): CreateChannelDraft {
  return {
    name: '',
    description: '',
    tags: [],
    projectId: null,
    visibility: null,
  };
}

/**
 * The channel being created, shared by the flow's two screens. Only one flow
 * can be open, and it is emptied when the flow closes.
 */
export const createChannelDraft$ = observable<CreateChannelDraft>(emptyDraft());

/** Who the channel starts with. */
export const channelPeople = createPeopleSelection();

export function resetCreateChannelDraft(): void {
  batch(() => {
    createChannelDraft$.set(emptyDraft());
    channelPeople.reset();
  });
}

export function addTag(tag: string): void {
  if (tag.length === 0 || createChannelDraft$.tags.peek().includes(tag)) return;
  // A new array, never `push`: `push` changes the array in place, and a
  // component that memoises on the array (the compiler does) would keep
  // showing the old one.
  createChannelDraft$.tags.set(tags => [...tags, tag]);
}

export function removeTag(tag: string): void {
  createChannelDraft$.tags.set(tags => tags.filter(other => other !== tag));
}
