/**
 * Colour maths for the generator: parse a token's value, mix two of them, and
 * write the result back as CSS. Mixing happens in OKLab, as CSS
 * `color-mix(in oklab, …)` does, so a derived state is worked out once here
 * rather than by the styling engine on the phone.
 */

type Rgba = { r: number; g: number; b: number; a: number };

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGBA = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

export function parseColor(value: string): Rgba {
  const v = value.trim();
  if (v === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = HEX.exec(v);
  if (hex) {
    let h = hex[1] ?? '';
    if (h.length === 3) h = [...h].map(c => c + c).join('');
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }
  const rgba = RGBA.exec(v);
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  throw new Error(`Not a colour the generator can read: ${value}`);
}

const toLinear = (c: number): number => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (l: number): number => {
  const s = l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, s)) * 255);
};

type Lab = { L: number; A: number; B: number };

function toOklab({ r, g, b }: Rgba): Lab {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    A: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    B: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function fromOklab({ L, A, B }: Lab, a: number): Rgba {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    a,
  };
}

export function formatColor({ r, g, b, a }: Rgba): string {
  const hex = (n: number): string => n.toString(16).padStart(2, '0');
  if (a >= 1) return `#${hex(r)}${hex(g)}${hex(b)}`;
  return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 1000) / 1000})`;
}

/**
 * `color-mix(in oklab, a weight, b)`: `weight` of `a`, the rest of `b`. With
 * `b` transparent the result is `a` at that opacity, as CSS does it.
 */
export function mix(a: string, weight: number, b: string): string {
  const ca = parseColor(a);
  const cb = parseColor(b);
  if (cb.a === 0) return formatColor({ ...ca, a: ca.a * weight });
  if (ca.a === 0) return formatColor({ ...cb, a: cb.a * (1 - weight) });
  const la = toOklab(ca);
  const lb = toOklab(cb);
  const lab = {
    L: la.L * weight + lb.L * (1 - weight),
    A: la.A * weight + lb.A * (1 - weight),
    B: la.B * weight + lb.B * (1 - weight),
  };
  return formatColor(fromOklab(lab, ca.a * weight + cb.a * (1 - weight)));
}
