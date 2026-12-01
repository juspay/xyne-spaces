import { beforeEach, describe, expect, it } from 'vitest';
import type { DependencyEdgeView } from '../../../services/clients/dependenciesApi';
import type { TicketDependencyView } from '../../../hooks/useDependencyState';
import { useDependencyHighlightStore } from './dependencyHighlightStore';

const edge = (over: Partial<DependencyEdgeView>): DependencyEdgeView => ({
  id: 'e',
  kind: 'BLOCKS',
  strength: 'SOFT',
  blockerTicketId: 'a',
  dependentTicketId: 'b',
  gatedStageId: null,
  satisfiedStageId: null,
  satisfiedAt: null,
  reviewNeededAt: null,
  override: null,
  restricted: false,
  ...over,
});

const view = (
  blockedBy: DependencyEdgeView[],
  blocking: DependencyEdgeView[],
): TicketDependencyView => ({
  primary: 'BLOCKED',
  atRiskDays: undefined,
  blockedBy,
  blocking,
  chain: { upstream: 0, downstream: 0 },
});

describe('dependency trace', () => {
  beforeEach(() => useDependencyHighlightStore.getState().clear());

  it('draws blocker-to-dependent links, coloured by the state of each link', () => {
    useDependencyHighlightStore
      .getState()
      .trace(
        'b',
        view(
          [edge({ id: '1', blockerTicketId: 'a', dependentTicketId: 'b', strength: 'HARD' })],
          [
            edge({ id: '2', blockerTicketId: 'b', dependentTicketId: 'c' }),
            edge({ id: '3', blockerTicketId: 'b', dependentTicketId: 'd', reviewNeededAt: 'x' }),
          ],
        ),
      );
    const { links, blockerIds, relatedIds } = useDependencyHighlightStore.getState();
    expect(links).toEqual([
      { from: 'a', to: 'b', tone: 'hard' },
      { from: 'b', to: 'c', tone: 'soft' },
      { from: 'b', to: 'd', tone: 'review' },
    ]);
    expect([...blockerIds]).toEqual(['a']);
    expect([...relatedIds].sort()).toEqual(['a', 'c', 'd']);
  });

  it('leaves sub-ticket links to the nested list, and draws only blocking links', () => {
    useDependencyHighlightStore
      .getState()
      .trace('b', view([edge({ kind: 'CHILD', blockerTicketId: 'a' })], []));
    const state = useDependencyHighlightStore.getState();
    expect(state.links).toEqual([]);
    expect(state.hiddenCount).toBe(0);
    expect([...state.relatedIds]).toEqual(['a']);
  });

  it('counts restricted tickets without ever drawing or naming them', () => {
    useDependencyHighlightStore
      .getState()
      .trace('b', view([edge({ blockerTicketId: 'restricted:abc123' })], []));
    const state = useDependencyHighlightStore.getState();
    expect(state.links).toEqual([]);
    expect(state.hiddenCount).toBe(1);
    expect(state.relatedIds.size).toBe(0);
  });
});
