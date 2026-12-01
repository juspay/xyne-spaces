import { describe, expect, it } from 'vitest';
import type { DependencyEdgeView } from '../../../services/clients/dependenciesApi';
import type { DependencySnapshot, TicketDependencyView } from '../../../hooks/useDependencyState';
import {
  describeBlocking,
  describePrimary,
  formatShortDate,
  isEdgeHard,
  isRestrictedId,
  otherTicket,
  stripText,
} from './dependencyPresentation';

const edge = (overrides: Partial<DependencyEdgeView> = {}): DependencyEdgeView => ({
  id: 'e1',
  kind: 'BLOCKS',
  strength: 'SOFT',
  blockerTicketId: 'blocker',
  dependentTicketId: 'me',
  gatedStageId: null,
  satisfiedStageId: null,
  satisfiedAt: null,
  reviewNeededAt: null,
  override: null,
  restricted: false,
  ...overrides,
});

const view = (overrides: Partial<TicketDependencyView> = {}): TicketDependencyView => ({
  primary: null,
  atRiskDays: undefined,
  blockedBy: [],
  blocking: [],
  chain: { upstream: 0, downstream: 0 },
  ...overrides,
});

const snapshot = (
  tickets: Array<{ id: string; xyneId: string; stageName: string; eta: string | null }>,
): DependencySnapshot => ({
  byTicket: new Map(),
  edgesById: new Map(),
  ticketsById: new Map(
    tickets.map(t => [t.id, { ...t, title: t.id, boardId: 'b', assignedTo: null }]),
  ),
  stagesById: new Map(),
  boardsById: new Map(),
});

describe('describePrimary', () => {
  it('says nothing when there is no state', () => {
    expect(describePrimary(undefined)).toBeNull();
    expect(describePrimary(view())).toBeNull();
  });

  it('marks a blocked ticket red with the count, and a hard block with a filled lock', () => {
    const soft = describePrimary(view({ primary: 'Blocked', blockedBy: [edge()] }));
    expect(soft).toMatchObject({
      label: 'Blocked by 1',
      tone: 'critical',
      filled: false,
      edge: 'critical',
    });
    const hard = describePrimary(
      view({ primary: 'Blocked', blockedBy: [edge({ strength: 'HARD' })] }),
    );
    expect(hard?.filled).toBe(true);
  });

  it('treats a board-level hard policy as hard even when the edge is soft', () => {
    const policy = {
      defaultStrength: 'HARD' as const,
      hardGateStageIds: [],
      automationOnSoftGate: 'PROCEED' as const,
    };
    expect(
      describePrimary(view({ primary: 'Blocked', blockedBy: [edge()] }), { policy })?.filled,
    ).toBe(true);
    const stagePolicy = {
      defaultStrength: 'SOFT' as const,
      hardGateStageIds: ['s1'],
      automationOnSoftGate: 'PROCEED' as const,
    };
    expect(isEdgeHard(edge({ gatedStageId: 's1' }), stagePolicy)).toBe(true);
    expect(isEdgeHard(edge({ gatedStageId: 's2' }), stagePolicy)).toBe(false);
  });

  it('gives at risk its slip in days and needs review its own icon and words', () => {
    expect(describePrimary(view({ primary: 'At risk', atRiskDays: 5 }))).toMatchObject({
      label: 'At risk · 5d',
      tone: 'warning',
      edge: 'warning',
    });
    expect(describePrimary(view({ primary: 'Needs review' }))).toMatchObject({
      label: 'Needs review',
      edge: 'warning',
    });
  });

  it('shows a paused ticket only when dependencies are involved', () => {
    expect(describePrimary(view({ primary: 'Paused' }))).toBeNull();
    const involved = describePrimary(view({ primary: 'Paused', blocking: [edge()] }), {
      pausedLabel: 'Waiting on client',
    });
    expect(involved).toMatchObject({ label: 'Waiting on client', tone: 'quiet', edge: null });
  });

  it('keeps gated-later and unblocked off the card edge', () => {
    expect(
      describePrimary(view({ primary: 'Gated later', blockedBy: [edge(), edge({ id: 'e2' })] })),
    ).toMatchObject({
      label: 'Blocked later · 2',
      edge: null,
    });
    expect(describePrimary(view({ primary: 'Unblocked' }))).toMatchObject({
      tone: 'success',
      edge: null,
    });
  });

  it('never relies on colour alone: every state has its own words or count', () => {
    const states = ['Blocked', 'Needs review', 'At risk', 'Gated later', 'Unblocked'] as const;
    for (const primary of states) {
      const spec = describePrimary(view({ primary, blockedBy: [edge()], atRiskDays: 2 }));
      expect(spec?.label.length).toBeGreaterThan(0);
      expect(spec?.aria.length).toBeGreaterThan(0);
    }
  });
});

describe('describeBlocking', () => {
  it('counts what this ticket holds up, and is absent when it holds nothing up', () => {
    expect(describeBlocking(view())).toBeNull();
    expect(describeBlocking(view({ blocking: [edge(), edge({ id: 'e2' })] }))).toMatchObject({
      label: 'Blocks 2',
    });
  });
});

describe('restricted tickets', () => {
  it('are recognised by their opaque id and never described', () => {
    expect(isRestrictedId('restricted:abc:blocker')).toBe(true);
    expect(isRestrictedId('XYN-1')).toBe(false);
    const restricted = edge({ blockerTicketId: 'restricted:abc:blocker' });
    expect(otherTicket(restricted, 'me', snapshot([]))).toBeNull();
  });
});

describe('stripText', () => {
  const due = '2026-12-02T00:00:00.000Z';

  it('names the single blocker with its stage and ETA', () => {
    const snap = snapshot([{ id: 'blocker', xyneId: 'XYN-150', stageName: 'In Dev', eta: due }]);
    const text = stripText('me', view({ primary: 'Blocked', blockedBy: [edge()] }), snap);
    expect(text).toContain('Blocked by XYN-150');
    expect(text).toContain('In Dev');
    expect(text).toContain('ETA');
  });

  it('summarises several blockers with the earliest ETA', () => {
    const snap = snapshot([
      { id: 'a', xyneId: 'XYN-1', stageName: 'x', eta: '2026-12-09T00:00:00.000Z' },
      { id: 'b', xyneId: 'XYN-2', stageName: 'x', eta: due },
      { id: 'c', xyneId: 'XYN-3', stageName: 'x', eta: null },
    ]);
    const edges = ['a', 'b', 'c'].map(id => edge({ id: `e-${id}`, blockerTicketId: id }));
    const text = stripText('me', view({ primary: 'Blocked', blockedBy: edges }), snap);
    expect(text).toBe(`Blocked by 3 · earliest ETA ${formatShortDate(due)}`);
  });

  it('says "restricted" for one blocker the viewer cannot read, naming nothing', () => {
    const text = stripText(
      'me',
      view({ primary: 'Blocked', blockedBy: [edge({ blockerTicketId: 'restricted:x:blocker' })] }),
      snapshot([]),
    );
    expect(text).toBe('Blocked by 1 restricted ticket');
  });

  it('has a line for review and at risk, and none for states that need no attention', () => {
    const snap = snapshot([]);
    expect(stripText('me', view({ primary: 'Needs review' }), snap)).toMatch(/Needs review/);
    expect(stripText('me', view({ primary: 'At risk', atRiskDays: 1 }), snap)).toMatch(
      /1 day after/,
    );
    expect(stripText('me', view({ primary: 'At risk', atRiskDays: 3 }), snap)).toMatch(
      /3 days after/,
    );
    for (const primary of ['Gated later', 'Unblocked', 'Paused'] as const) {
      expect(stripText('me', view({ primary }), snap)).toBeNull();
    }
    expect(stripText('me', undefined, snap)).toBeNull();
    expect(stripText('me', view({ primary: 'Blocked' }), null)).toBeNull();
  });
});

describe('formatShortDate', () => {
  it('formats dates and tolerates missing or invalid ones', () => {
    expect(formatShortDate(null)).toBeNull();
    expect(formatShortDate('not a date')).toBeNull();
    expect(formatShortDate('2026-12-02T12:00:00.000Z')).toMatch(/Dec/);
  });
});
