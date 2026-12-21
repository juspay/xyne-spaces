import { type ReactElement } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { BlurSurface, type BlurSurfaceProps } from '@/modules/xyne-blur';
import { withAlpha } from '@/src/utils/color';

import { useVisualEffects } from './visual-effects';

/** How far up from its bottom edge a fading surface builds to full colour, as the blur's tint does. */
const FADE_LENGTH = 56;

/**
 * A `BlurSurface` that follows Settings → Power saving: glass only while
 * liquid glass is on, and plain colour, with no native blur at all, while blur
 * is off. Same props, same place: lay it first inside the surface it fills.
 */
export function EffectSurface(props: BlurSurfaceProps): ReactElement {
  const { blur, glass } = useVisualEffects();
  const isGlass = props.material === 'glass' && glass;

  if (!blur && !isGlass) {
    return (
      <PlainSurface
        style={props.style}
        color={props.tintColor}
        cornerRadius={props.cornerRadius ?? 0}
        fades={props.fadeEdge === 'bottom'}
      />
    );
  }
  return <BlurSurface {...props} material={isGlass ? 'glass' : 'frost'} />;
}

type PlainSurfaceProps = {
  style: StyleProp<ViewStyle>;
  color: string;
  cornerRadius: number;
  /** Clear at the bottom edge, building to full colour above it. */
  fades: boolean;
};

/**
 * What a surface is with blur off: its own colour, solid, since nothing behind
 * it is softened any more and content showing through would fight what sits
 * on it. A fading header keeps its fade, so the content still slides under it.
 */
export function PlainSurface({
  style,
  color,
  cornerRadius,
  fades,
}: PlainSurfaceProps): ReactElement {
  if (!fades) {
    return (
      <View
        pointerEvents='none'
        style={[style, { backgroundColor: color, borderRadius: cornerRadius }]}
      />
    );
  }
  return (
    <View pointerEvents='none' style={style}>
      <View style={[styles.solid, { backgroundColor: color }]} />
      <LinearGradient colors={[color, withAlpha(color, 0)]} style={styles.fade} />
    </View>
  );
}

const styles = StyleSheet.create({
  solid: {
    flex: 1,
  },
  fade: {
    height: FADE_LENGTH,
  },
});
