import { useCallback, useRef, useState, type ReactElement } from 'react';
import { StyleSheet, View, type ViewInstance } from 'react-native';
import { useKeyboardState } from 'react-native-keyboard-controller';

import { useBarAnchorRect, type BarAnchor } from '../../hooks/use-bar-anchor';
import { mentionsCardPlacement } from '../../model/mentions-card';
import type { WindowRect } from '../../model/window-rect';
import { ConversationOverlayLayer } from '../conversation-overlay-layer';

type MentionsCardLayerProps = {
  anchor: BarAnchor;
  /** The card, given the most height it may take. */
  children: (maxHeight: number) => ReactElement;
};

/**
 * The mentions card, drawn above the typing bar but outside it, as the composer
 * dock clips to the bar's height: on iOS in a full-window overlay, on Android in
 * the app's root portal host.
 */
export function MentionsCardLayer({ anchor, children }: MentionsCardLayerProps): ReactElement {
  const bar = useBarAnchorRect(anchor);
  const keyboardHeight = useKeyboardState(state => state.height);
  const layerRef = useRef<ViewInstance>(null);
  const [layer, setLayer] = useState<WindowRect | null>(null);

  const handleLayerLayout = useCallback((): void => {
    layerRef.current?.measureInWindow((x, y, width, height) => setLayer({ x, y, width, height }));
  }, []);

  const placement =
    bar !== null && layer !== null ? mentionsCardPlacement(bar, layer, keyboardHeight) : null;

  return (
    <ConversationOverlayLayer android='portal'>
      <View
        ref={layerRef}
        collapsable={false}
        pointerEvents='box-none'
        style={StyleSheet.absoluteFill}
        onLayout={handleLayerLayout}
      >
        {placement === null ? null : (
          <View
            pointerEvents='box-none'
            style={[
              styles.box,
              { left: placement.left, width: placement.width, height: placement.bottomEdge },
            ]}
          >
            {children(placement.maxHeight)}
          </View>
        )}
      </View>
    </ConversationOverlayLayer>
  );
}

const styles = StyleSheet.create({
  box: { position: 'absolute', top: 0, justifyContent: 'flex-end' },
});
