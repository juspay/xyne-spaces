import { batch, observable, type Observable } from '@legendapp/state';

import type { ChannelVisibility } from '../model/channel-fields';

type CreateChannelDraft = {
  /**
   * Who is picked, as a lookup. A row subscribes to its own key, so ticking
   * one person re-renders that row and nothing else in a list of thousands.
   */
  selected: Record<string, true>;
  /** The same people in the order they were picked: the chips, the members card. */
  order: string[];
  /** The chip tapped once, waiting for a second tap to remove it. */
  armedChipId: string | null;
  name: string;
  description: string;
  tags: string[];
  /** Chosen in the project tray. `null` until then: the default stands. */
  projectId: string | null;
  /** Chosen with the switch. `null` until then: the smart default stands. */
  visibility: ChannelVisibility | null;
};

function emptyDraft(): CreateChannelDraft {
  return {
    selected: {},
    order: [],
    armedChipId: null,
    name: '',
    description: '',
    tags: [],
    projectId: null,
    visibility: null,
  };
}

/**
 * The channel being created, shared by the flow's two screens.
 *
 * A store rather than state in the flow's layout: the people list reads one
 * key per row, which a context value could not offer without re-rendering
 * every row. Only one flow can be open, and it is emptied when the flow
 * closes.
 */
export const createChannelDraft$ = observable<CreateChannelDraft>(emptyDraft());

/**
 * Whether one person is picked, as a node a row can subscribe to alone.
 * Legend creates a record's node on first access, picked or not.
 */
export function isPersonPicked$(id: string): Observable<true> {
  return createChannelDraft$.selected[id]!;
}

export function resetCreateChannelDraft(): void {
  createChannelDraft$.set(emptyDraft());
}

export function togglePerson(id: string): void {
  batch(() => {
    if (isPersonPicked$(id).peek() === true) {
      unpickPerson(id);
    } else {
      isPersonPicked$(id).set(true);
      // A new array, never `push`: `push` changes the array in place, and a
      // component that memoises on the array (the compiler does) would keep
      // showing the old one.
      createChannelDraft$.order.set(order => [...order, id]);
    }
    createChannelDraft$.armedChipId.set(null);
  });
}

export function removePerson(id: string): void {
  batch(() => {
    unpickPerson(id);
    createChannelDraft$.armedChipId.set(null);
  });
}

function unpickPerson(id: string): void {
  isPersonPicked$(id).delete();
  createChannelDraft$.order.set(order => order.filter(other => other !== id));
}

/**
 * A tap on a chip: the first arms it, showing that a second will remove it;
 * the second removes it. Arming one disarms any other.
 */
export function tapPersonChip(id: string): void {
  if (createChannelDraft$.armedChipId.peek() === id) {
    removePerson(id);
  } else {
    createChannelDraft$.armedChipId.set(id);
  }
}

/** Backspace in an empty search field: the last person picked goes. */
export function removeLastPerson(): void {
  const order = createChannelDraft$.order.peek();
  const last = order[order.length - 1];
  if (last !== undefined) removePerson(last);
}

export function addTag(tag: string): void {
  if (tag.length === 0 || createChannelDraft$.tags.peek().includes(tag)) return;
  // A new array, for the same reason as `order`.
  createChannelDraft$.tags.set(tags => [...tags, tag]);
}

export function removeTag(tag: string): void {
  createChannelDraft$.tags.set(tags => tags.filter(other => other !== tag));
}
