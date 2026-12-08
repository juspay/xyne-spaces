import type { ComponentType, ReactElement, Ref } from 'react';
import type { SvgProps } from 'react-native-svg';
import { useNativeCSSVariable } from 'uniwind';

/** Any icon drawn in `currentColor` with its colour on the root: lucide's, and ours. */
type IconComponent = ComponentType<SvgProps & { size?: number }>;

export type ThemedIconProps = SvgProps & {
  icon: IconComponent;
  /** The CSS variable the icon is drawn in, e.g. `--color-spaces-text-low`. */
  colorVariable: string;
  size?: number;
};

/**
 * An icon in a theme colour that follows a theme change without a render:
 * the colour is the icon root's one `color` prop, which the native theme
 * engine rewrites. Use it where `useCSSVariable` would only colour an icon.
 */
export function ThemedIcon({ icon, colorVariable, ...props }: ThemedIconProps): ReactElement {
  const color = useNativeCSSVariable(colorVariable, 'color');
  // Lucide's icons forward their ref to the `Svg`, but their type leaves it
  // out; ours take it as a prop.
  const IconWithRef = icon as ComponentType<SvgProps & { size?: number; ref?: Ref<unknown> }>;
  return <IconWithRef {...props} color={color.value as string} ref={color.ref} />;
}
