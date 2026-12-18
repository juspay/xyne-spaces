/**
 * Every token, with no React or React Native: safe to import from constants
 * and models that plain Node tests load. Components can use the main
 * `@/src/design-system` entry, which re-exports all of this.
 */
export { SEMANTIC_ROLES, cssVar, type SemanticRole } from './roles';
export { ANIMATION_CONFIG, DURATION, OPACITY, PRESSED_SCALE } from './motion';
export {
  RADIUS,
  RADIUS_STEPS,
  SHADOW_NAMES,
  boxShadow,
  shadowVar,
  type RadiusStep,
  type ShadowName,
} from './shape';
export { FONTS, ICON_SIZE, TEXT_STEPS, TEXT_STYLE, type TextStep } from './typography';
/**
 * The raw ramps, for colours that don't change with the theme: white text on
 * a photo, a black scrim over a video. Anything that should follow light and
 * dark is a role instead.
 */
export {
  black,
  blue,
  coral,
  green,
  indigo,
  neutral,
  orange,
  purple,
  red,
  tileGlyph,
  tileGradient,
  white,
  type TileGradient,
} from './primitives';
