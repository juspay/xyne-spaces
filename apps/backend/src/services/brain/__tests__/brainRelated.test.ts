/** The rows the reads ask for, from a list in memory: only the filters relatedRows uses. */
type Row = Record<string, unknown>;
let mockRows: Row[] = [];
const mockMatches = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([key, want]) => {
    if (key === 'OR') return (want as Row[]).some((part) => mockMatches(row, part));
    const have = row[key];
    if (want === null || typeof want !== 'object') return have === want;
    const w = want as { has?: string; hasSome?: string[]; in?: string[]; lt?: string; not?: string };
    if (w.has !== undefined) return (have as string[]).includes(w.has);
    if (w.hasSome) return w.hasSome.some((v) => (have as string[]).includes(v));
    if (w.in) return w.in.includes(have as string);
    if (w.lt !== undefined) return (have as string) < w.lt;
    return have !== w.not;
  });
const mockFindMany = jest.fn(async ({ where, orderBy, take }: { where: Row; orderBy?: Record<string, 'asc' | 'desc'>[]; take?: number }) =>
  mockRows
    .filter((row) => mockMatches(row, where))
    .sort((a, b) => {
      for (const by of orderBy ?? []) {
        const [key, dir] = Object.entries(by)[0]!;
        const order = String(a[key] ?? '').localeCompare(String(b[key] ?? ''));
        if (order) return dir === 'asc' ? order : -order;
      }
      return 0;
    })
    .slice(0, take),
);
jest.mock('@/database/client', () => ({ db: { brainPage: { findMany: mockFindMany } } }));
jest.mock('@/services/encryption/unreadableBuilder', () => ({ composeBatch: jest.fn() }));
jest.mock('@/services/encryption/facts', () => ({ deriveFactsFor: jest.fn() }));

import { openForEncryptionService, UnreadableString } from '@xyne/spec';
import { generatedBlocks, type BrainPageRow } from '../brainGenerated';
import { MAX_EVENTS, relatedRows } from '../brainRelated';

const box = (v: string) => UnreadableString.make(v);
type Names = { slug: string; partOf?: string | null; affects?: string[]; causedBy?: string[]; supersedes?: string[] };
/** A row given by slugs, as it is stored: the page and the pages it points at are ids, its own slug sealed. */
const ids = ({ slug, partOf = null, affects = [], causedBy = [], supersedes = [] }: Names) => {
  const all = (slugs: string[]) => slugs.map((s) => `p_${s}`);
  return { pageSlug: box(slug), pageId: `p_${slug}`, partOf: partOf && `p_${partOf}`, affects: all(affects), causedBy: all(causedBy), supersedes: all(supersedes) };
};
/** The block as it is read once opened. */
const filled = ({ block, values }: { block: string; values: UnreadableString[] }) => block.replace(/\{\{v:(\d+)\}\}/g, (_match, n: string) => openForEncryptionService(values[Number(n)]!));
const row = (over: Omit<Partial<BrainPageRow>, keyof Names> & Names) => ({
  ownerUserId: 'u1', workspaceId: 'w1', personKeys: [],
  type: 'thing', kind: 'track', date: null,
  title: box(over.slug), oneLiner: box(over.slug), taskText: null, state: null, ownerLabel: null, ownerKey: null, taskForLabel: null, taskForKey: null, pageUpdatedAt: null,
  due: null, ticketKey: null, createdFrom: null, firstSourceId: null, lastDate: null, ...over, ...ids(over),
});
const status = (slug: string, date: string, state: string, affects: string) => row({ slug, type: 'event', kind: 'status', date, state, affects: [affects] });

/** "| track | state | since |" of the product's table, from the rows relatedRows reads. */
async function stateOf(track: string): Promise<string[]> {
  const product = mockRows.find((r) => r['pageId'] === 'p_prod') as unknown as BrainPageRow;
  const { rows, cut } = await relatedRows({ userId: 'u1', workspaceId: 'w1' }, product, undefined);
  expect(cut).toBe(true);
  const block = filled(generatedBlocks(rows, ['p_prod'], undefined, '2026-12-22').get('p_prod')!);
  const line = block.split('\n').find((l) => l.startsWith(`| [[${track}`))!;
  return line.split(' | ').slice(1, 3);
}

describe('relatedRows: a track of a product with more events than are read', () => {
  // Enough newer events about another track that older ones are left out.
  const busy = Array.from({ length: MAX_EVENTS + 10 }, (_, i) => row({ slug: `busy-${String(i).padStart(5, '0')}`, type: 'event', kind: 'change', date: '2026-12-10', affects: ['busy'] }));
  const base = [row({ slug: 'prod', kind: 'product' }), row({ slug: 'busy', partOf: 'prod' }), row({ slug: 'pay', partOf: 'prod' }), ...busy];

  beforeEach(() => mockFindMany.mockClear());

  it('has the state of its latest status nothing replaced, however many newer ones were', async () => {
    const replaced = Array.from({ length: 8 }, (_, i) => status(`s-${i}`, `2026-05-0${i + 1}`, 'done', 'pay'));
    mockRows = [
      ...base,
      // The newest is among the events read; the rest are not.
      status('s-new', '2026-12-20', 'done', 'pay'),
      ...replaced,
      status('s-old', '2026-02-01', 'blocked', 'pay'),
      row({ slug: 'fix', type: 'event', kind: 'decision', date: '2026-01-01', affects: ['elsewhere'], supersedes: ['s-new', ...replaced.map((_, i) => `s-${i}`)] }),
    ];
    expect((await stateOf('pay'))[0]).toContain('blocked');
    expect((await stateOf('pay'))[1]).toBe('2026-02-01');
  });

  it('is active since its first event when every status was replaced', async () => {
    mockRows = [
      ...base,
      status('s-new', '2026-12-20', 'done', 'pay'),
      row({ slug: 'first', type: 'event', kind: 'decision', date: '2026-01-05', affects: ['pay'] }),
      row({ slug: 'fix', type: 'event', kind: 'decision', date: '2026-12-21', affects: ['pay'], supersedes: ['s-new'] }),
    ];
    expect(await stateOf('pay')).toEqual(['active', '2026-01-05']);
  });
});
