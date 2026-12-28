import {
  useCallback,
  useLayoutEffect,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { useVirtualizer, type VirtualItem, type Virtualizer } from '@tanstack/react-virtual';

const THREAD_LIST_PADDING_TOP = 16;
const ESTIMATED_ROW_HEIGHT = 88;
const ROW_OVERSCAN = 8;
const MAX_REMEMBERED_THREAD_LAYOUTS = 30;
const rememberedThreadLayouts = new Map<string, VirtualItem[]>();

const rememberThreadLayout = (conversationId: string, layout: VirtualItem[]): void => {
  rememberedThreadLayouts.delete(conversationId);
  rememberedThreadLayouts.set(conversationId, layout);
  if (rememberedThreadLayouts.size <= MAX_REMEMBERED_THREAD_LAYOUTS) return;
  const oldest = rememberedThreadLayouts.keys().next().value;
  if (oldest !== undefined) rememberedThreadLayouts.delete(oldest);
};

type ThreadVirtualRowsProps = {
  conversationId: string;
  count: number;
  getItemKey: (index: number) => string;
  renderRow: (index: number) => ReactNode;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  virtualizerRef: RefObject<Virtualizer<HTMLDivElement, Element> | null>;
  paddingEnd: number;
};

export const ThreadVirtualRows = ({
  conversationId,
  count,
  getItemKey,
  renderRow,
  scrollContainerRef,
  contentRef,
  virtualizerRef,
  paddingEnd,
}: ThreadVirtualRowsProps): ReactElement => {
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    getItemKey,
    overscan: ROW_OVERSCAN,
    paddingStart: THREAD_LIST_PADDING_TOP,
    paddingEnd,
    initialMeasurementsCache: rememberedThreadLayouts.get(conversationId) ?? [],
    directDomUpdates: true,
    useFlushSync: false,
  });

  useLayoutEffect(() => {
    virtualizerRef.current = virtualizer;
    return (): void => {
      rememberThreadLayout(conversationId, virtualizer.measurementsCache);
      if (virtualizerRef.current === virtualizer) virtualizerRef.current = null;
    };
  }, [conversationId, virtualizer, virtualizerRef]);

  const setContainer = useCallback(
    (node: HTMLDivElement | null): void => {
      virtualizer.containerRef(node);
      contentRef.current = node;
    },
    [virtualizer, contentRef],
  );

  return (
    <div ref={setContainer} style={{ position: 'relative', width: '100%' }}>
      {virtualizer.getVirtualItems().map(item => (
        <div
          key={item.key}
          data-index={item.index}
          ref={virtualizer.measureElement}
          style={{ position: 'absolute', top: 0, left: 0, width: '100%' }}
        >
          {renderRow(item.index)}
        </div>
      ))}
    </div>
  );
};
