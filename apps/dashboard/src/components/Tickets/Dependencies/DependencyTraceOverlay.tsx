import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  DEPENDENCY_FILTER_SELECTION,
  useDependencyHighlightStore,
  type TraceTone,
} from './dependencyHighlightStore';

export const TRACE_TONE: Record<TraceTone, { colour: string; dash?: string; label: string }> = {
  hard: { colour: '#dc2626', label: 'Hard block' },
  soft: { colour: '#d97706', label: 'Soft block' },
  review: { colour: '#7c3aed', dash: '7 5', label: 'Needs review' },
};

interface DrawnLink {
  key: string;
  path: string;
  tone: TraceTone;
}

/**
 * A card to draw an arrow to. Only cards on a board canvas qualify: over a chat thread or a list
 * an arrow would cut across text, so those views get the rings and the legend only.
 */
const cardOf = (ticketId: string): HTMLElement | null => {
  const card = document.querySelector<HTMLElement>(
    `[data-dependency-ticket="${CSS.escape(ticketId)}"]`,
  );
  return card?.closest('[data-dependency-canvas]') ? card : null;
};

const HEAD = 10;

/**
 * The path between two cards, leaving and entering on the sides that face each other. Cards that
 * sit close together get a short straight connector (a curve would loop), reaching a little into
 * each card so the arrowhead is never swallowed by the gap.
 */
function connector(from: DOMRect, to: DOMRect): string {
  const overlapLeft = Math.max(from.left, to.left);
  const overlapRight = Math.min(from.right, to.right);
  const stacked = overlapRight - overlapLeft > 24;
  if (stacked) {
    const fromAbove = from.bottom <= to.top + 8;
    const x = (overlapLeft + overlapRight) / 2;
    const gap = fromAbove ? to.top - from.bottom : from.top - to.bottom;
    const reach = gap < HEAD * 2 ? HEAD : 0;
    const y1 = fromAbove ? from.bottom - reach : from.top + reach;
    const y2 = fromAbove ? to.top + reach : to.bottom - reach;
    if (gap < 120) return `M${x},${y1} L${x},${y2}`;
    const pull = Math.min(gap / 2, 120);
    const dir = fromAbove ? 1 : -1;
    const x1 = from.left + from.width / 2;
    const x2 = to.left + to.width / 2;
    return `M${x1},${fromAbove ? from.bottom : from.top} C${x1},${(fromAbove ? from.bottom : from.top) + pull * dir} ${x2},${(fromAbove ? to.top : to.bottom) - pull * dir} ${x2},${fromAbove ? to.top : to.bottom}`;
  }
  const fromLeftOfTo = from.right <= to.left + 8;
  const gap = fromLeftOfTo ? to.left - from.right : from.left - to.right;
  const dir = fromLeftOfTo ? 1 : -1;
  const reach = gap < HEAD * 2 ? HEAD : 0;
  const x1 = (fromLeftOfTo ? from.right : from.left) - reach * dir;
  const x2 = (fromLeftOfTo ? to.left : to.right) + reach * dir;
  const y1 = from.top + from.height / 2;
  const y2 = to.top + to.height / 2;
  if (gap < 160) {
    // Through the gutter between the two columns: out, along, in. The last run is always
    // horizontal and long enough to carry the head, so it points straight at the card.
    const turn = x2 - dir * Math.max(HEAD + 6, Math.min(gap / 2, 40));
    const dy = y2 - y1;
    const radius = Math.min(10, Math.abs(dy) / 2, Math.abs(turn - x1));
    if (radius < 2) return `M${x1},${y1} L${turn},${y1} L${turn},${y2} L${x2},${y2}`;
    const sy = Math.sign(dy);
    return [
      `M${x1},${y1}`,
      `L${turn - dir * radius},${y1}`,
      `Q${turn},${y1} ${turn},${y1 + sy * radius}`,
      `L${turn},${y2 - sy * radius}`,
      `Q${turn},${y2} ${turn + dir * radius},${y2}`,
      `L${x2},${y2}`,
    ].join(' ');
  }
  const pull = Math.min(Math.max(Math.abs(x2 - x1) / 2, 16), 140);
  return `M${x1},${y1} C${x1 + pull * dir},${y1} ${x2 - pull * dir},${y2} ${x2},${y2}`;
}

/**
 * Draws an arrow for each link of the traced ticket, from the blocker to the ticket it holds up,
 * coloured by the link's state. It follows scrolling and layout changes, and goes away when the
 * trace is cleared or you leave the page the trace started on.
 */
export const DependencyTraceOverlay = (): ReactElement | null => {
  const selectedId = useDependencyHighlightStore(state => state.selectedId);
  const links = useDependencyHighlightStore(state => state.links);
  const clear = useDependencyHighlightStore(state => state.clear);
  const [drawn, setDrawn] = useState<DrawnLink[]>([]);
  const startedAt = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedId || selectedId === DEPENDENCY_FILTER_SELECTION) {
      startedAt.current = null;
      setDrawn([]);
      return;
    }
    startedAt.current = window.location.pathname;
    let frame = 0;
    let last = '';
    const tick = (): void => {
      if (window.location.pathname !== startedAt.current) {
        clear();
        return;
      }
      const next: DrawnLink[] = [];
      for (const link of links) {
        const from = cardOf(link.from);
        const to = cardOf(link.to);
        if (!from || !to) continue;
        next.push({
          key: `${link.from}>${link.to}`,
          path: connector(from.getBoundingClientRect(), to.getBoundingClientRect()),
          tone: link.tone,
        });
      }
      const signature = next.map(item => `${item.key}${item.path}${item.tone}`).join('|');
      if (signature !== last) {
        last = signature;
        setDrawn(next);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [selectedId, links, clear]);

  if (drawn.length === 0) return null;
  return (
    <svg
      className='pointer-events-none fixed inset-0 z-40 h-full w-full'
      aria-hidden
      data-testid='dependency-trace-overlay'
    >
      <defs>
        {(Object.keys(TRACE_TONE) as TraceTone[]).map(tone => (
          <marker
            key={tone}
            id={`dependency-arrow-${tone}`}
            viewBox='0 0 10 10'
            refX='8'
            refY='5'
            markerUnits='userSpaceOnUse'
            markerWidth={HEAD}
            markerHeight={HEAD}
            orient='auto'
          >
            <path d='M0,0 L10,5 L0,10 z' fill={TRACE_TONE[tone].colour} />
          </marker>
        ))}
      </defs>
      {drawn.map(item => (
        <path
          key={item.key}
          d={item.path}
          fill='none'
          stroke={TRACE_TONE[item.tone].colour}
          strokeWidth={3}
          strokeLinecap='round'
          {...(TRACE_TONE[item.tone].dash ? { strokeDasharray: TRACE_TONE[item.tone].dash } : {})}
          markerEnd={`url(#dependency-arrow-${item.tone})`}
        />
      ))}
    </svg>
  );
};
