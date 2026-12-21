import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../../packages/xyne-claw-shared/browser/device', () => ({
  currentDevice: vi.fn(() => Promise.resolve(undefined)),
}));
vi.mock('../../../../../../packages/xyne-claw-shared/browser/transit', () => ({
  TransitReader: class {},
}));

import {
  fillMarkers,
  LIST_OPEN_CONCURRENCY,
  LIST_RETRY_ASKS,
  LIST_RETRY_MS,
  ListMarkerStore,
  markerIds,
  wholeMarkerId,
} from '../listMarkers';

const id = (n: number): string => `r_${n.toString(16).padStart(24, '0')}`;
const marker = (n: number): string => `⟦ref:${id(n)}⟧`;

type OpenRefs = (slug: string, conv: string, ids: string[]) => Promise<Map<string, string>>;

/** A store whose references all open to `text of <id>`, unless `openRefs` says otherwise. */
const storeOf = (
  openRefs: OpenRefs = (_slug, _conv, ids) =>
    Promise.resolve(new Map(ids.map(i => [i, `text of ${i}`]))),
  canOpen = true,
): {
  store: ListMarkerStore;
  openRefs: ReturnType<typeof vi.fn<OpenRefs>>;
  clock: { now: number };
} => {
  const clock = { now: 0 };
  const spy = vi.fn(openRefs);
  const store = new ListMarkerStore({
    openRefs: spy,
    canOpen: () => Promise.resolve(canOpen),
    now: () => clock.now,
  });
  return { store, openRefs: spy, clock };
};

describe('markers in text', () => {
  it('finds each reference once', () => {
    expect(markerIds(`${marker(1)} and ${marker(2)} and ${marker(1)}`)).toEqual([id(1), id(2)]);
    expect(markerIds('plain')).toEqual([]);
    expect(markerIds(null)).toEqual([]);
  });

  it('takes a whole-string marker only', () => {
    expect(wholeMarkerId(marker(3))).toBe(id(3));
    expect(wholeMarkerId(`/design ${marker(3)}`)).toBeUndefined();
    expect(wholeMarkerId('')).toBeUndefined();
  });

  it('fills markers only when every one is opened', () => {
    const read = (i: string): string | undefined => (i === id(1) ? 'one' : undefined);
    expect(fillMarkers(`a ${marker(1)} b`, read)).toBe('a one b');
    expect(fillMarkers(`${marker(1)} ${marker(2)}`, read)).toBeUndefined();
  });
});

describe('ListMarkerStore', () => {
  it('opens one request per conversation of an agent, for calls made together', async () => {
    const { store, openRefs } = storeOf();
    const done = Promise.all([
      store.open([{ slug: 'a', conversationId: 'c1', ids: [id(1)] }]),
      store.open([
        { slug: 'a', conversationId: 'c1', ids: [id(2)] },
        { slug: 'a', conversationId: 'c2', ids: [id(3)] },
        { slug: 'b', conversationId: 'c1', ids: [id(4)] },
      ]),
    ]);
    expect(store.state(id(1))).toBe('pending');
    await done;
    expect(openRefs.mock.calls).toEqual([
      ['a', 'c1', [id(1), id(2)]],
      ['a', 'c2', [id(3)]],
      ['b', 'c1', [id(4)]],
    ]);
    expect(store.text(id(2))).toBe(`text of ${id(2)}`);
    expect(store.state(id(4))).toBe('opened');
  });

  it('does not ask again for what it opened', async () => {
    const { store, openRefs } = storeOf();
    const rows = [{ slug: 'a', conversationId: 'c1', ids: [id(1)] }];
    await store.open(rows);
    await store.open(rows);
    expect(openRefs).toHaveBeenCalledTimes(1);
  });

  it(`opens at most ${LIST_OPEN_CONCURRENCY} conversations at a time`, async () => {
    let running = 0;
    let most = 0;
    const { store, openRefs } = storeOf(async (_slug, _conv, ids) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise(resolve => setTimeout(resolve, 1));
      running -= 1;
      return new Map(ids.map(i => [i, 'x']));
    });
    await store.open(
      Array.from({ length: 20 }, (_, n) => ({ slug: 'a', conversationId: `c${n}`, ids: [id(n)] })),
    );
    expect(openRefs).toHaveBeenCalledTimes(20);
    expect(most).toBe(LIST_OPEN_CONCURRENCY);
  });

  it('tells its listeners when something was opened', async () => {
    const { store } = storeOf();
    const listener = vi.fn();
    const before = store.version();
    const unsubscribe = store.subscribe(listener);
    await store.open([{ slug: 'a', conversationId: 'c1', ids: [id(1)] }]);
    expect(listener).toHaveBeenCalled();
    expect(store.version()).not.toBe(before);
    unsubscribe();
  });

  it('gives up on a reference that was not found or was refused', async () => {
    const { store, openRefs } = storeOf((_slug, conv) =>
      conv === 'refused' ? Promise.reject(new Error('403')) : Promise.resolve(new Map()),
    );
    const rows = [
      { slug: 'a', conversationId: 'c1', ids: [id(1)] },
      { slug: 'a', conversationId: 'refused', ids: [id(2)] },
    ];
    await store.open(rows);
    expect(store.state(id(1))).toBe('unavailable');
    expect(store.state(id(2))).toBe('unavailable');
    await store.open(rows);
    expect(openRefs).toHaveBeenCalledTimes(2);
  });

  it('asks again for a missing title after its wait, a set number of times', async () => {
    const { store, openRefs, clock } = storeOf(() => Promise.resolve(new Map()));
    const rows = [{ slug: 'a', conversationId: 'c1', ids: [id(1), id(2)], retryIds: [id(1)] }];
    await store.open(rows);
    expect(store.state(id(1))).toBe('pending');
    expect(store.state(id(2))).toBe('unavailable');
    expect(store.waiting(rows)).toBe(true);

    clock.now = LIST_RETRY_MS - 1;
    await store.open(rows);
    expect(openRefs).toHaveBeenCalledTimes(1);

    for (let ask = 2; ask <= LIST_RETRY_ASKS + 2; ask++) {
      clock.now += LIST_RETRY_MS;
      await store.open(rows);
    }
    // Only the title is asked for again, and no more than LIST_RETRY_ASKS times in all.
    expect(openRefs).toHaveBeenCalledTimes(LIST_RETRY_ASKS);
    expect(openRefs.mock.calls[1]).toEqual(['a', 'c1', [id(1)]]);
    expect(store.state(id(1))).toBe('unavailable');
    expect(store.waiting(rows)).toBe(false);
  });

  it('shows a title that is written later', async () => {
    let written = false;
    const { store, clock } = storeOf((_slug, _conv, ids) =>
      Promise.resolve(written ? new Map(ids.map(i => [i, 'A title'])) : new Map()),
    );
    const rows = [{ slug: 'a', conversationId: 'c1', ids: [id(1)], retryIds: [id(1)] }];
    await store.open(rows);
    written = true;
    clock.now = LIST_RETRY_MS;
    await store.open(rows);
    expect(store.text(id(1))).toBe('A title');
    expect(store.waiting(rows)).toBe(false);
  });

  it('asks for nothing in a browser without an approved device, and opens once it has one', async () => {
    const clock = { now: 0 };
    let approved = false;
    const openRefs = vi.fn<OpenRefs>((_slug, _conv, ids) =>
      Promise.resolve(new Map(ids.map(i => [i, 'x']))),
    );
    const store = new ListMarkerStore({
      openRefs,
      canOpen: () => Promise.resolve(approved),
      now: () => clock.now,
    });
    const rows = [{ slug: 'a', conversationId: 'c1', ids: [id(1)] }];
    await store.open(rows);
    expect(openRefs).not.toHaveBeenCalled();
    expect(store.state(id(1))).toBe('unavailable');
    approved = true;
    await store.open(rows);
    expect(store.text(id(1))).toBe('x');
  });

  it('skips rows that name no agent or conversation', async () => {
    const { store, openRefs } = storeOf();
    await store.open([
      { slug: '', conversationId: 'c1', ids: [id(1)] },
      { slug: 'a', conversationId: '', ids: [id(2)] },
    ]);
    expect(openRefs).not.toHaveBeenCalled();
  });
});
