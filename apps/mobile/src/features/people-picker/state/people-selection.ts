import { batch, observable, type Observable } from '@legendapp/state';

type SelectionState = {
  /**
   * Who is picked, as a lookup. A row subscribes to its own key, so ticking
   * one person re-renders that row and nothing else in a list of thousands.
   */
  selected: Record<string, true>;
  /** The same people in the order they were picked: the chips, a members list. */
  order: string[];
  /** The chip tapped once, waiting for a second tap to remove it. */
  armedChipId: string | null;
};

/** What a tap on a row did. */
export type ToggleResult = 'picked' | 'removed' | 'full';

export type PeopleSelection = {
  readonly state$: Observable<SelectionState>;
  /** The most that can be picked, if there is a limit. */
  readonly max: number | undefined;
  /**
   * Whether one person is picked, as a node a row can subscribe to alone.
   * Legend creates a record's node on first access, picked or not.
   */
  isPersonPicked$: (id: string) => Observable<true>;
  /** Picks or puts back. At the limit a pick is refused, and says so. */
  togglePerson: (id: string) => ToggleResult;
  removePerson: (id: string) => void;
  /**
   * A tap on a chip: the first arms it, showing that a second will remove it;
   * the second removes it. Arming one disarms any other.
   */
  tapPersonChip: (id: string) => void;
  /** Backspace in an empty search field: the last person picked goes. */
  removeLastPerson: () => void;
  reset: () => void;
};

function emptyState(): SelectionState {
  return { selected: {}, order: [], armedChipId: null };
}

/**
 * The people picked in one flow, shared by its screens.
 *
 * A store rather than React state: the people list reads one key per row,
 * which a context value could not offer without re-rendering every row. Make
 * one per flow, at module scope, and reset it when the flow closes.
 */
export function createPeopleSelection({ max }: { max?: number } = {}): PeopleSelection {
  const state$ = observable<SelectionState>(emptyState());

  const isPersonPicked$ = (id: string): Observable<true> => state$.selected[id]!;

  const unpickPerson = (id: string): void => {
    isPersonPicked$(id).delete();
    state$.order.set(order => order.filter(other => other !== id));
  };

  const removePerson = (id: string): void => {
    batch(() => {
      unpickPerson(id);
      state$.armedChipId.set(null);
    });
  };

  return {
    state$,
    max,
    isPersonPicked$,
    togglePerson: (id): ToggleResult => {
      if (isPersonPicked$(id).peek() === true) {
        removePerson(id);
        return 'removed';
      }
      if (max !== undefined && state$.order.peek().length >= max) return 'full';
      batch(() => {
        isPersonPicked$(id).set(true);
        // A new array, never `push`: `push` changes the array in place, and a
        // component that memoises on the array (the compiler does) would keep
        // showing the old one.
        state$.order.set(order => [...order, id]);
        state$.armedChipId.set(null);
      });
      return 'picked';
    },
    removePerson,
    tapPersonChip: (id): void => {
      if (state$.armedChipId.peek() === id) {
        removePerson(id);
      } else {
        state$.armedChipId.set(id);
      }
    },
    removeLastPerson: (): void => {
      const order = state$.order.peek();
      const last = order[order.length - 1];
      if (last !== undefined) removePerson(last);
    },
    reset: () => state$.set(emptyState()),
  };
}
