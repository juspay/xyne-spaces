import { openForEncryptionService, UnreadableString } from '@xyne/spec';
import { generatedBlocks, type BrainPageRow } from '../brainGenerated';

jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/services/encryption/unreadableBuilder', () => ({ composeBatch: jest.fn() }));
jest.mock('@/services/encryption/facts', () => ({ deriveFactsFor: jest.fn() }));

const box = (v: string) => UnreadableString.make(v);
type Names = { slug: string; partOf?: string | null; affects?: string[]; causedBy?: string[]; supersedes?: string[] };
/** A row given by slugs, as it is stored: the page and the pages it points at are ids, its own slug sealed. */
const ids = ({ slug, partOf = null, affects = [], causedBy = [], supersedes = [] }: Names) => {
  const all = (slugs: string[]) => slugs.map((s) => `p_${s}`);
  return { pageSlug: box(slug), pageId: `p_${slug}`, partOf: partOf && `p_${partOf}`, affects: all(affects), causedBy: all(causedBy), supersedes: all(supersedes) };
};
/** The block as it is read once opened. */
const filled = ({ block, values }: { block: string; values: UnreadableString[] }) => block.replace(/\{\{v:(\d+)\}\}/g, (_match, n: string) => openForEncryptionService(values[Number(n)]!));
type Over = Omit<Partial<BrainPageRow>, keyof Names> & Names;
const row = (over: Over): BrainPageRow => ({
  type: 'thing', kind: 'track', date: null, personKeys: [],
  title: box(`T-${over.slug}`), oneLiner: box(`O-${over.slug}`), taskText: null, state: null, ownerLabel: null, ownerKey: null, taskForLabel: null, taskForKey: null, pageUpdatedAt: null,
  due: null, ticketKey: null, createdFrom: null, firstSourceId: null, lastDate: null, ...over, ...ids(over),
});
const task = (over: Over) => row({ type: 'task', kind: 'task', title: null, oneLiner: null, taskText: box('Write the runbook'), state: 'committed', ...over });

const brain = [
  row({ slug: 'pay' }),
  row({ slug: 'cutover', type: 'event', kind: 'status', date: '2026-12-03', state: 'done', affects: ['pay'] }),
  task({ slug: 't_1', partOf: 'pay', ownerLabel: box('Asha K'), ownerKey: 'k-asha', date: '2026-12-01', due: '2026-12-26', pageUpdatedAt: '2026-12-20' }),
];

describe('generatedBlocks', () => {
  it('builds only the pages asked for, with sealed text as placeholders numbered from 0', () => {
    const blocks = generatedBlocks(brain, ['p_pay', 'p_not-in-this-brain'], undefined, '2026-12-22');
    expect([...blocks.keys()]).toEqual(['p_pay']);
    const { block, values } = blocks.get('p_pay')!;
    expect(block).toContain('2026-12-03');
    // Not even the name of the page it links to is readable here.
    expect(block).not.toMatch(/cutover|runbook/);
    expect(filled(blocks.get('p_pay')!)).toContain('[[cutover|T-cutover]]');
    const named = [...block.matchAll(/\{\{v:(\d+)\}\}/g)].map((m) => Number(m[1]));
    expect(new Set(named)).toEqual(new Set(values.map((_, i) => i)));
  });

  it('never lets plain text read as a placeholder', () => {
    const rows = [row({ slug: 'asha-k', kind: 'person', personKeys: ['k-asha'] }), task({ slug: 't_2', ownerKey: 'k-asha', ownerLabel: box('Asha K'), taskForKey: 'k-me', taskForLabel: box('Ravi') })];
    const { block } = generatedBlocks(rows, ['p_asha-k'], { name: 'Ravi {{v:0}}', aliases: ['k-me'] }, '2026-12-22').get('p_asha-k')!;
    expect(block).toContain('Open between you and Ravi { {v:0}}');
  });

  it("matches people by key and shows their names as placeholders: a person's page has their tasks, a track links to its owner", () => {
    const rows = [
      row({ slug: 'prod', kind: 'product' }),
      row({ slug: 'pay', partOf: 'prod', ownerLabel: box('Asha K'), ownerKey: 'k-asha' }),
      row({ slug: 'sync', partOf: 'prod', ownerLabel: box('Meera'), ownerKey: 'k-meera' }),
      row({ slug: 'asha-k', kind: 'person', personKeys: ['k-asha', 'k-ash'] }),
      row({ slug: 'sync-up', type: 'event', kind: 'meeting', date: '2026-12-05', affects: ['sync'], personKeys: ['k-ash', 'k-me'] }),
      task({ slug: 't_1', ownerLabel: box('Ash'), ownerKey: 'k-ash', state: 'committed' }),
      task({ slug: 't_2', ownerLabel: box('Meera'), ownerKey: 'k-meera' }),
    ];
    const blocks = generatedBlocks(rows, ['p_prod', 'p_asha-k'], { name: 'Ravi', aliases: ['k-me'] }, '2026-12-22');
    const person = blocks.get('p_asha-k')!.block;
    expect(person).toContain('## Meetings with Ravi');
    expect(person.match(/Write|{{v:\d+}} \|  \|/g)).toHaveLength(1);
    const tracks = filled(blocks.get('p_prod')!).split('\n').filter((line) => line.startsWith('| [['));
    expect(tracks[0]).toMatch(/^\| \[\[pay.*\[\[asha-k/);
    expect(tracks[1]).toMatch(/^\| \[\[sync.*\| Meera \|/);
    for (const { block } of blocks.values()) expect(block).not.toMatch(/k-asha|k-ash\b|k-me|Asha K|Meera/);
  });

  it('is as of the day it is opened: a task turns overdue with no change to the Brain', () => {
    const on = (day: string) => generatedBlocks(brain, ['p_pay'], undefined, day).get('p_pay')!.block;
    expect(on('2026-12-26')).not.toContain('overdue');
    expect(on('2026-12-27')).toContain('overdue');
  });

  it('leaves out a page with nothing to show', () => {
    expect(generatedBlocks([row({ slug: 'a' })], ['p_a'], undefined, '2026-12-22').size).toBe(0);
  });
});
