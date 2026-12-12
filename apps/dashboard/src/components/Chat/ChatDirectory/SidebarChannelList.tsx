import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { useDndContext } from '@dnd-kit/core';
import type { VisibleChannel } from '../../../machines/stateMachine';
import SortableChannelItem from './SortableChannelItem';

/** Groups longer than this render only the rows near the viewport. */
export const VIRTUALIZE_THRESHOLD = 100;
/**
 * ChannelItemV2 is `h-9 mt-px`: 2.25rem plus a 1px top margin, so 37px at the default 16px root
 * font. Read from the root font size rather than hardcoded, or a larger browser font setting
 * makes rows taller than the slots they are placed in and they overlap.
 */
const readRowHeight = (): number =>
  2.25 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) + 1;
const OVERSCAN = 10;

interface SidebarChannelListProps {
  channels: VisibleChannel[];
  unreadCounts: Record<string, number>;
  activeChannelId: string | undefined;
  hasSections: boolean;
  onMoveToSection: (channelId: string, sectionId: string | null) => void;
}

type RowProps = Omit<SidebarChannelListProps, 'channels'> & { channel: VisibleChannel };

const Row = ({
  channel,
  unreadCounts,
  activeChannelId,
  hasSections,
  onMoveToSection,
}: RowProps): ReactElement => (
  <SortableChannelItem
    channel={channel}
    unreadCount={unreadCounts[channel.id] ?? 0}
    isActive={activeChannelId === channel.id}
    hasSections={hasSections}
    onMoveToSection={onMoveToSection}
  />
);

const findScrollParent = (el: HTMLElement): HTMLElement | null => {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
};

interface VirtualRowsProps extends SidebarChannelListProps {
  listEl: HTMLElement;
  scrollEl: HTMLElement;
  rowHeight: number;
}

/**
 * The list sits partway down the sidebar's scroller, below other groups that open, close and
 * change size. Rather than a scrollMargin measured once, the scroll offset handed to the
 * virtualizer is measured relative to the list's own top on every scroll and every layout
 * change in the scroller, so rows line up however the groups above it move.
 */
const VirtualRows = ({ listEl, scrollEl, rowHeight, ...props }: VirtualRowsProps): ReactElement => {
  const { channels } = props;
  const offsetInList = useCallback(
    () => scrollEl.getBoundingClientRect().top - listEl.getBoundingClientRect().top,
    [listEl, scrollEl],
  );

  // Keep the row being dragged mounted even when it scrolls out of range, or dnd-kit loses it.
  const { active } = useDndContext();
  const draggedIndex = active ? channels.findIndex(c => c.id === active.id) : -1;
  const rangeExtractor = useCallback(
    (range: Range): number[] => {
      const indexes = defaultRangeExtractor(range);
      if (draggedIndex >= 0 && !indexes.includes(draggedIndex)) {
        indexes.push(draggedIndex);
        indexes.sort((a, b) => a - b);
      }
      return indexes;
    },
    [draggedIndex],
  );

  const virtualizer = useVirtualizer({
    count: channels.length,
    getScrollElement: () => scrollEl,
    estimateSize: () => rowHeight,
    overscan: OVERSCAN,
    getItemKey: index => channels[index]?.id ?? index,
    rangeExtractor,
    // Built only once the scroller is known (see SidebarChannelList), so the first range is
    // computed from the real position instead of the top of the list.
    initialOffset: offsetInList,
    // Offsets are relative to the list, so convert back before touching the scroller. The
    // virtualizer scrolls to its initial offset on mount; this makes that a no-op instead of a
    // jump to the top of the sidebar.
    scrollToFn: (offset, { adjustments = 0, behavior }) => {
      const listTop = scrollEl.scrollTop - offsetInList();
      scrollEl.scrollTo({ top: offset + adjustments + listTop, ...(behavior && { behavior }) });
    },
    observeElementOffset: (_instance, onOffset) => {
      const update = (): void => onOffset(offsetInList(), false);
      update();
      scrollEl.addEventListener('scroll', update, { passive: true });
      const resizeObserver = new ResizeObserver(update);
      for (const child of Array.from(scrollEl.children)) resizeObserver.observe(child);
      return () => {
        scrollEl.removeEventListener('scroll', update);
        resizeObserver.disconnect();
      };
    },
  });

  return (
    <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
      {virtualizer.getVirtualItems().map(item => {
        const channel = channels[item.index];
        if (!channel) return null;
        return (
          <div
            key={channel.id}
            className='absolute inset-x-0 top-0'
            style={{ transform: `translateY(${item.start}px)` }}
          >
            <Row channel={channel} {...props} />
          </div>
        );
      })}
    </div>
  );
};

/**
 * Rows for one sidebar group. Short groups render every row; long ones (the "All" filter can
 * list every channel a user is in) render only what is near the viewport, so opening a group,
 * marking it read or any other update costs the same at 150 rows as at 1,500.
 */
const SidebarChannelList = (props: SidebarChannelListProps): ReactElement => {
  const { channels } = props;
  const virtualize = channels.length > VIRTUALIZE_THRESHOLD;
  // Read whenever the list becomes virtual, which includes each time the group is opened.
  const rowHeight = useMemo(() => (virtualize ? readRowHeight() : 0), [virtualize]);
  const listRef = useRef<HTMLDivElement>(null);
  const [elements, setElements] = useState<{ listEl: HTMLElement; scrollEl: HTMLElement } | null>(
    null,
  );

  useLayoutEffect(() => {
    // The list element goes away while the group is short, so forget it; otherwise growing past
    // the threshold again would measure against the detached element and place no rows.
    if (!virtualize) {
      setElements(null);
      return;
    }
    if (elements || !listRef.current) return;
    const scrollEl = findScrollParent(listRef.current);
    if (scrollEl) setElements({ listEl: listRef.current, scrollEl });
  }, [virtualize, elements]);

  if (!virtualize) {
    return (
      <>
        {channels.map(channel => (
          <Row key={channel.id} channel={channel} {...props} />
        ))}
      </>
    );
  }

  return (
    // Reserves the full height until the scroller is known, so the group opens at its real size.
    <div ref={listRef} style={elements ? undefined : { height: channels.length * rowHeight }}>
      {elements && <VirtualRows {...props} {...elements} rowHeight={rowHeight} />}
    </div>
  );
};

export default SidebarChannelList;
