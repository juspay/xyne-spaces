import { memo, type ReactElement } from 'react';
import { Circle, Defs, Path, Pattern, Rect } from 'react-native-svg';

/** A drawing's colours, each one an `illustration-*` design token. */
export type DrawingColours = {
  outline: string;
  detail: string;
  grain: string;
  face: string;
  wall: string;
  recess: string;
  /** Null where the page draws no halo (light). */
  glow: string | null;
};

export type DrawingProps = { c: DrawingColours };

/** A halo's three rings, widest last, each fainter: a blur drawn as strokes. */
const RING_OPACITY = [0.07, 0.035, 0.015] as const;

/** The soft halo round an object's outline `d`, in dark only. */
export function Glow({
  c,
  d,
  transform,
  widths = [5, 10, 16],
}: {
  c: DrawingColours;
  d: string;
  transform?: string;
  widths?: readonly [number, number, number];
}): ReactElement | null {
  const halo = c.glow;
  if (halo === null) return null;
  return (
    <>
      {widths.map((width, ring) => (
        <Path
          key={ring}
          d={d}
          {...(transform === undefined ? {} : { transform })}
          fill='none'
          stroke={halo}
          strokeWidth={width}
          strokeLinejoin='round'
          strokeLinecap='round'
          strokeOpacity={RING_OPACITY[ring] ?? 0}
        />
      ))}
    </>
  );
}

const STEPS = 8;
const COLUMNS = 4;
const ROW = Math.sqrt(3) / 2;
const TILE_HEIGHT = STEPS * ROW;
/** Staggered dots one unit apart, in a tile of four columns and eight rows. */
const DOTS = Array.from({ length: STEPS }, (_, y) => {
  const xs: number[] = [];
  for (let x = y % 2 === 0 ? 0.5 : 0; x <= COLUMNS; x++) xs.push(x);
  return xs.map(x => ({ x, y: (y + 0.5) * ROW }));
}).flat();
/** Each step's dot radius, from the lit edge (p0) into the shadow (p7). */
const RADII = Array.from(
  { length: STEPS },
  (_, step) => 0.27 * (0.32 + (0.68 * step) / (STEPS - 1)),
);

/**
 * The wall's dot screen, patterns p0 to p7, that every drawing fills its walls
 * with. A tile this large because Android draws a tile into a whole-pixel
 * bitmap, and a small one loses too much to the rounding.
 */
export const Grain = memo(function Grain({ c }: DrawingProps): ReactElement {
  return (
    <Defs>
      {RADII.map((r, step) => (
        <Pattern
          key={step}
          id={`p${step}`}
          width={COLUMNS}
          height={TILE_HEIGHT}
          patternUnits='userSpaceOnUse'
        >
          <Rect width={COLUMNS} height={TILE_HEIGHT} fill={c.wall} />
          {DOTS.map(dot => (
            <Circle key={`${dot.x},${dot.y}`} cx={dot.x} cy={dot.y} r={r} fill={c.grain} />
          ))}
        </Pattern>
      ))}
    </Defs>
  );
});
