import type { Observable } from '@legendapp/state';
import { useObserveEffect } from '@legendapp/state/react';
import { useRef, type ReactElement, type ReactNode } from 'react';
import { I18nManager, StyleSheet, View } from 'react-native';
import PagerView, {
  type PageScrollStateChangedNativeEvent,
  type PagerViewOnPageScrollEvent,
  type PagerViewOnPageSelectedEvent,
} from 'react-native-pager-view';
import { useReducedMotion } from 'react-native-reanimated';

import { haptics } from '@/src/utils/haptics';

/**
 * How far past the page it is on a drag must be to choose the next one. A
 * little over half each way, so a finger resting at the middle does not flick
 * the chip, and buzz, back and forth.
 */
const SWITCH_PAST = 0.55;

const LAYOUT_DIRECTION = I18nManager.isRTL ? 'rtl' : 'ltr';

export type PagerProps<Id extends string> = {
  /** The pages, left to right. Keep the array stable (module-level or memoised): indexes are kept across renders. */
  ids: readonly Id[];
  /** The page on show; a chip setting it slides the pager there. */
  active$: Observable<Id>;
  onSelect: (id: Id) => void;
  renderPage: (id: Id) => ReactNode;
};

/**
 * Swipeable pages under a row of filter chips, one per chip. The native pager
 * (`react-native-pager-view`) does the paging, so it flings on the UI thread
 * and leaves vertical drags to the lists inside. Each page stays mounted and
 * keeps its scroll.
 *
 * A drag picks its page a little past halfway, so the chip moves with the
 * finger rather than once the page has settled; a chip tap slides the pager,
 * or jumps it under Reduce Motion.
 */
export function Pager<Id extends string>({
  ids,
  active$,
  onSelect,
  renderPage,
}: PagerProps<Id>): ReactElement {
  const pagerRef = useRef<PagerView>(null);
  const reduceMotion = useReducedMotion();
  /** The page the pager is on or heading to. */
  const page = useRef(Math.max(0, ids.indexOf(active$.peek())));
  /** Only a finger moves the chip mid-scroll; a chip's own slide passes the pages between. */
  const isDragging = useRef(false);
  /** Where a chip's slide is going; the pages it passes on the way are not chosen. */
  const target = useRef<number | null>(null);

  useObserveEffect(
    () => active$.get(),
    ({ value }) => {
      const index = value === undefined ? -1 : ids.indexOf(value);
      if (index < 0 || index === page.current) return;
      page.current = index;
      isDragging.current = false;
      target.current = index;
      if (reduceMotion) pagerRef.current?.setPageWithoutAnimation(index);
      else pagerRef.current?.setPage(index);
    },
  );

  const choose = (index: number): void => {
    const id = ids[index];
    if (id === undefined || index === page.current) return;
    page.current = index;
    void haptics.selection();
    onSelect(id);
  };

  const handleScrollState = (event: PageScrollStateChangedNativeEvent): void => {
    const state = event.nativeEvent.pageScrollState;
    isDragging.current = state === 'dragging';
    if (state === 'idle') target.current = null;
  };

  const handleScroll = (event: PagerViewOnPageScrollEvent): void => {
    if (!isDragging.current) return;
    const { position, offset } = event.nativeEvent;
    const at = position + offset;
    if (Math.abs(at - page.current) > SWITCH_PAST) choose(Math.round(at));
  };

  const handleSelected = (event: PagerViewOnPageSelectedEvent): void => {
    const { position } = event.nativeEvent;
    if (target.current !== null) {
      if (position !== target.current) return;
      target.current = null;
    }
    choose(position);
  };

  return (
    <PagerView
      ref={pagerRef}
      // A native view outside Uniwind's mapping, so it takes a style, not a class.
      style={styles.fill}
      initialPage={page.current}
      layoutDirection={LAYOUT_DIRECTION}
      overdrag
      onPageScrollStateChanged={handleScrollState}
      onPageScroll={handleScroll}
      onPageSelected={handleSelected}
    >
      {ids.map(id => (
        <View key={id} collapsable={false} className='flex-1'>
          {renderPage(id)}
        </View>
      ))}
    </PagerView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
