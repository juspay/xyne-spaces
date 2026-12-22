import { api, requestPathsOf } from '@xyne/spec';
import { EVENT_KINDS, ROW_LIMITS, THING_KINDS } from '@xyne/brain-core';

const pageFields = api.vespaSearch.claw.brainPageWrite.body.shape.fields;
const taskFields = api.vespaSearch.claw.brainTaskWrite.body.shape.fields;
const S1 = 's_0123456789ab';

const page = (over: Record<string, unknown> = {}) => ({
  kind: 'track', date: '', partOf: '', affects: [], causedBy: [], supersedes: [], links: [], sourceIds: [S1],
  state: '', updatedAt: '2026-12-07', ...over,
});

/** The contract keeps its own copy of brain-core's values (it can't import it): these keep the two the same. */
describe('the row fields a Brain write may send', () => {
  it('takes every kind brain-core has, and no other word', () => {
    expect([...pageFields.shape.kind.options].sort()).toEqual([...THING_KINDS, ...EVENT_KINDS].sort());
    expect(pageFields.safeParse(page({ kind: 'the Acme deal' })).success).toBe(false);
  });

  it('takes only source ids as source ids, on a page and a task', () => {
    expect(pageFields.safeParse(page()).success).toBe(true);
    for (const fields of [pageFields, taskFields]) {
      expect(fields.shape.sourceIds.safeParse([S1]).success).toBe(true);
      expect(fields.shape.sourceIds.safeParse(['what Acme said']).success).toBe(false);
    }
  });

  it("has brain-core's limits", () => {
    const { shape } = pageFields;
    const most: [keyof typeof shape, number, string][] = [
      ['affects', ROW_LIMITS.refs, 'a'], ['causedBy', ROW_LIMITS.refs, 'a'], ['supersedes', ROW_LIMITS.refs, 'a'],
      ['links', ROW_LIMITS.links, 'a'], ['sourceIds', ROW_LIMITS.sourceIds, S1],
    ];
    for (const [field, limit, value] of most) {
      expect([field, shape[field].safeParse(Array(limit).fill(value)).success]).toEqual([field, true]);
      expect([field, shape[field].safeParse(Array(limit + 1).fill(value)).success]).toEqual([field, false]);
    }
  });

  it('has no readable place for a name: names are sealed fields of their own', () => {
    for (const { shape } of [pageFields, taskFields]) {
      for (const field of ['participants', 'people', 'owner', 'for', 'aliases']) expect(Object.keys(shape)).not.toContain(field);
    }
    expect(requestPathsOf(api.vespaSearch.claw.brainPageWrite.body).unreadable).toEqual(expect.arrayContaining(['people', 'owner']));
    expect(requestPathsOf(api.vespaSearch.claw.brainTaskWrite.body).unreadable).toEqual(expect.arrayContaining(['owner', 'for']));
  });
});
