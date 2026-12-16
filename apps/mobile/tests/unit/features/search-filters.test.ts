import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  appliesTo,
  chipsFor,
  filterCount,
  forTab,
  NO_FILTERS,
  toRequestFilters,
  type SearchFilters,
} from '@/src/features/search/filters';

const TICKET_PICKS: SearchFilters = {
  ...NO_FILTERS,
  assignees: [{ id: 'u1', label: 'Tom' }],
  boards: [{ id: 'b1', label: 'Delivery' }],
  priority: 'HIGH',
  statuses: ['STARTED', 'TODO'],
  showArchived: true,
};

describe('search filters for tickets', () => {
  it('offers the ticket filters on Tickets only', () => {
    for (const filter of ['assignee', 'board', 'priority', 'status', 'showArchived'] as const) {
      assert.equal(appliesTo(filter, 'tickets'), true, filter);
      assert.equal(appliesTo(filter, 'messages'), false, filter);
      assert.equal(appliesTo(filter, 'files'), false, filter);
    }
    assert.equal(appliesTo('with', 'tickets'), false);
    assert.equal(appliesTo('with', 'messages'), true);
  });

  it('drops them on the way to another tab, and keeps them on Tickets', () => {
    assert.deepEqual(forTab(TICKET_PICKS, 'messages'), NO_FILTERS);
    assert.deepEqual(forTab(TICKET_PICKS, 'files'), NO_FILTERS);
    assert.deepEqual(forTab(TICKET_PICKS, 'tickets'), TICKET_PICKS);
  });

  it('drops the messages-only ones on the way to Tickets', () => {
    const picks = { ...TICKET_PICKS, with: [{ id: 'u2', label: 'Ana' }], includeBots: true };
    assert.deepEqual(forTab(picks, 'tickets'), TICKET_PICKS);
  });

  it('counts each pick and shows each as a chip that takes only itself off', () => {
    assert.equal(filterCount(TICKET_PICKS), 6);
    const chips = chipsFor(TICKET_PICKS);
    assert.deepEqual(
      chips.map(chip => chip.label),
      [
        'Assigned to Tom',
        'Board Delivery',
        'High priority',
        'In progress',
        'To do',
        'Including archived',
      ],
    );
    const withoutStarted = chips.find(chip => chip.key === 'status:STARTED')!.remove();
    assert.deepEqual(withoutStarted.statuses, ['TODO']);
    assert.equal(filterCount(withoutStarted), 5);
  });

  it('hands them to the request builder', () => {
    const { structured } = toRequestFilters(TICKET_PICKS);
    assert.deepEqual(structured.assignees, [{ id: 'u1', label: 'Tom' }]);
    assert.deepEqual(structured.boards, [{ id: 'b1', label: 'Delivery' }]);
    assert.equal(structured.priority, 'HIGH');
    assert.deepEqual(structured.statuses, ['STARTED', 'TODO']);
    assert.equal(structured.showArchived, true);
  });
});
