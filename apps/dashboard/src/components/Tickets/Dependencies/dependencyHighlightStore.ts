import { create } from 'zustand';
import type { TicketDependencyView } from '../../../hooks/useDependencyState';
import { isRestrictedId } from './dependencyPresentation';

export type TraceTone = 'hard' | 'soft' | 'review';

/** One arrow in a trace: it runs from the blocker to the ticket it holds up. */
export interface TraceLink {
  from: string;
  to: string;
  tone: TraceTone;
}

interface HighlightStore {
  /** The direct links of the selected ticket, for drawing arrows between cards. */
  links: readonly TraceLink[];
  /** How many tickets the trace could not name (restricted), so the legend can say so. */
  hiddenCount: number;
  trace: (ticketId: string, view: TicketDependencyView) => void;
  /** The ticket whose dependencies are being traced, or null when nothing is highlighted. */
  selectedId: string | null;
  /** Tickets on the other end of its edges. Restricted tickets are never listed. */
  relatedIds: ReadonlySet<string>;
  /** The subset of related tickets that hold the selected ticket up. */
  blockerIds: ReadonlySet<string>;
  set: (selectedId: string, relatedIds: Iterable<string>, blockerIds?: Iterable<string>) => void;
  clear: () => void;
}

/** The selection used while a dependency filter spotlights tickets; Escape does not clear it. */
export const DEPENDENCY_FILTER_SELECTION = '__dependency-filter__';

let escapeListener: ((event: KeyboardEvent) => void) | null = null;

export const useDependencyHighlightStore = create<HighlightStore>(set => ({
  selectedId: null,
  relatedIds: new Set(),
  blockerIds: new Set(),
  links: [],
  hiddenCount: 0,
  trace: (ticketId, view) => {
    const edges = [...view.blockedBy, ...view.blocking];
    // Sub-ticket links are already drawn by the nested list under the parent, so only blocking
    // links get an arrow.
    const links: TraceLink[] = edges.flatMap(edge =>
      edge.kind !== 'BLOCKS' ||
      isRestrictedId(edge.blockerTicketId) ||
      isRestrictedId(edge.dependentTicketId)
        ? []
        : [
            {
              from: edge.blockerTicketId,
              to: edge.dependentTicketId,
              tone: edge.reviewNeededAt ? 'review' : edge.strength === 'HARD' ? 'hard' : 'soft',
            } satisfies TraceLink,
          ],
    );
    const hiddenCount = edges.filter(
      edge => isRestrictedId(edge.blockerTicketId) || isRestrictedId(edge.dependentTicketId),
    ).length;
    useDependencyHighlightStore
      .getState()
      .set(ticketId, relatedTicketIds(ticketId, view), blockerTicketIds(ticketId, view));
    useDependencyHighlightStore.setState({ links, hiddenCount });
  },
  set: (selectedId, relatedIds, blockerIds = []) => {
    set({
      selectedId,
      relatedIds: new Set(relatedIds),
      blockerIds: new Set(blockerIds),
      links: [],
      hiddenCount: 0,
    });
    if (!escapeListener && typeof document !== 'undefined') {
      escapeListener = event => {
        const { selectedId: current, clear } = useDependencyHighlightStore.getState();
        if (event.key === 'Escape' && current !== DEPENDENCY_FILTER_SELECTION) clear();
      };
      document.addEventListener('keydown', escapeListener);
    }
  },
  clear: () => {
    set({
      selectedId: null,
      relatedIds: new Set(),
      blockerIds: new Set(),
      links: [],
      hiddenCount: 0,
    });
    if (escapeListener && typeof document !== 'undefined') {
      document.removeEventListener('keydown', escapeListener);
      escapeListener = null;
    }
  },
}));

/** The ids a ticket's open edges point at, for outlining them in whatever view is showing. */
export function relatedTicketIds(ticketId: string, view: TicketDependencyView): string[] {
  return [...view.blockedBy, ...view.blocking].flatMap(edge => {
    const other = edge.blockerTicketId === ticketId ? edge.dependentTicketId : edge.blockerTicketId;
    return isRestrictedId(other) ? [] : [other];
  });
}

/** The ids of the tickets holding this one up, for colouring them differently from its dependents. */
export function blockerTicketIds(ticketId: string, view: TicketDependencyView): string[] {
  return view.blockedBy.flatMap(edge =>
    edge.dependentTicketId === ticketId && !isRestrictedId(edge.blockerTicketId)
      ? [edge.blockerTicketId]
      : [],
  );
}

export type HighlightRole = 'selected' | 'blocker' | 'dependent' | 'dimmed' | null;

/** How a card should look while a trace is active: outlined, ringed, or pushed back. */
export function useHighlightRole(ticketId: string): HighlightRole {
  const selectedId = useDependencyHighlightStore(state => state.selectedId);
  const relatedIds = useDependencyHighlightStore(state => state.relatedIds);
  const blockerIds = useDependencyHighlightStore(state => state.blockerIds);
  if (!selectedId) return null;
  if (ticketId === selectedId) return 'selected';
  if (!relatedIds.has(ticketId)) return 'dimmed';
  return blockerIds.has(ticketId) ? 'blocker' : 'dependent';
}

export const HIGHLIGHT_CLASS: Record<Exclude<HighlightRole, null>, string> = {
  selected: 'ring-[3px] ring-foreground ring-offset-2 ring-offset-background',
  blocker: 'ring-[3px] ring-red-500 ring-offset-2 ring-offset-background',
  dependent: 'ring-[3px] ring-sky-500 ring-offset-2 ring-offset-background',
  dimmed: 'opacity-45',
};
