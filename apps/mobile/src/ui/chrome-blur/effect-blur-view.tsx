import { type ReactElement } from 'react';
import { View } from 'react-native';
import { BlurView, type BlurViewProps } from 'expo-blur';

import { useVisualEffects } from './visual-effects';

/** expo-blur's default intensity. */
const DEFAULT_INTENSITY = 50;

/**
 * What expo-blur itself draws where it cannot blur: the tint's colour, at an
 * opacity that follows the intensity. Only the tints the app uses are listed;
 * any other gets expo-blur's `default`.
 */
function plainColor(intensity: number, tint: BlurViewProps['tint']): string {
  const opacity = intensity / 100;
  if (tint === 'dark') return `rgba(25,25,25,${opacity * 0.78})`;
  if (tint === 'light') return `rgba(249,249,249,${opacity * 0.78})`;
  return `rgba(255,255,255,${opacity * 0.3})`;
}

/**
 * expo-blur's `BlurView`, following Settings → Power saving: with blur off it
 * is a plain view in the colour expo-blur falls back to on devices that cannot
 * blur, so each place keeps the weight it was designed with. Same props.
 */
export function EffectBlurView(props: BlurViewProps): ReactElement {
  const { blur } = useVisualEffects();
  return blur ? <BlurView {...props} /> : <PlainBlurView {...props} />;
}

function PlainBlurView({
  intensity = DEFAULT_INTENSITY,
  tint,
  // The blur's own settings, which a plain view has no use for.
  blurTarget: _blurTarget,
  blurReductionFactor: _blurReductionFactor,
  experimentalBlurMethod: _experimentalBlurMethod,
  blurMethod: _blurMethod,
  style,
  ...viewProps
}: BlurViewProps): ReactElement {
  return <View {...viewProps} style={[style, { backgroundColor: plainColor(intensity, tint) }]} />;
}
