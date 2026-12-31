import { memo, useMemo, type ReactElement } from 'react';
import Svg from 'react-native-svg';
import { useCSSVariable } from 'uniwind';

import { cssVar, useIsDark } from '@/src/design-system';

import { DRAWINGS, type EmptyIllustrationName } from './drawings';
import { Grain, type DrawingColours } from './drawings/parts';

export type { EmptyIllustrationName };

/** The drawings' canvas, in their own units. */
const VIEW_WIDTH = 120;
const VIEW_HEIGHT = 100;
const ILLUSTRATION_WIDTH = 132;

const ROLES = [
  cssVar('illustration-outline'),
  cssVar('illustration-detail'),
  cssVar('illustration-grain'),
  cssVar('illustration-face'),
  cssVar('illustration-wall'),
  cssVar('illustration-recess'),
  cssVar('illustration-glow'),
];

type EmptyStateIllustrationProps = {
  name: EmptyIllustrationName;
  /** Rendered width in points; height follows the 6:5 drawing. */
  width?: number;
};

/** An empty list's picture: one object, embossed in the `illustration-*` colours. */
export const EmptyStateIllustration = memo(function EmptyStateIllustration({
  name,
  width = ILLUSTRATION_WIDTH,
}: EmptyStateIllustrationProps): ReactElement {
  const [outline, detail, grain, face, wall, recess, glow] = useCSSVariable(ROLES);
  const isDark = useIsDark();
  const colours = useMemo(
    (): DrawingColours => ({
      outline: String(outline),
      detail: String(detail),
      grain: String(grain),
      face: String(face),
      wall: String(wall),
      recess: String(recess),
      glow: isDark ? String(glow) : null,
    }),
    [outline, detail, grain, face, wall, recess, glow, isDark],
  );
  const Drawing = DRAWINGS[name];
  return (
    <Svg
      width={width}
      height={(width * VIEW_HEIGHT) / VIEW_WIDTH}
      viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
    >
      <Grain c={colours} />
      <Drawing c={colours} />
    </Svg>
  );
});
