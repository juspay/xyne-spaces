import { CSSProperties, RefObject, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { cn } from '@/utils/classNames';
import type { KnobValues } from '../stories/types';

/**
 * "Try a change": a trial is a set of overrides applied to the now side of the canvas only, never
 * written anywhere. Colour tokens and the radius/spacing scales are CSS variables set on the now
 * pane (the theme is wired with `@theme inline`, so `bg-primary` reads `--primary` where it is
 * used); extra classes are merged onto the component's root with cn(), as a call site would.
 */

/** The theme tokens a trial can repaint, as the dashboard names them (bare HSL in each theme). */
export const TRIAL_TOKENS = [
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'accent',
  'accent-foreground',
  'muted',
  'muted-foreground',
  'background',
  'foreground',
  'card',
  'popover',
  'border',
  'input',
  'ring',
  'destructive',
] as const;
export type TrialToken = (typeof TRIAL_TOKENS)[number];

export interface Trial {
  /** token → another token's name, or a colour as "h s% l%". */
  tokens: Partial<Record<TrialToken, string>>;
  /** --radius in rem; undefined keeps the theme's. */
  radius?: number | undefined;
  /** --spacing in rem; undefined keeps 0.25rem. */
  spacing?: number | undefined;
  classes: string;
  knobs: KnobValues;
}

export const EMPTY_TRIAL: Trial = { tokens: {}, classes: '', knobs: {} };

export const isEmptyTrial = (t: Trial): boolean =>
  Object.keys(t.tokens).length === 0 &&
  t.radius === undefined &&
  t.spacing === undefined &&
  t.classes.trim() === '';

const isTokenName = (v: string): v is TrialToken => (TRIAL_TOKENS as readonly string[]).includes(v);

/** The CSS variables a trial sets on the now pane. */
export const trialStyle = (t: Trial): CSSProperties => {
  const style: Record<string, string> = {};
  for (const [token, value] of Object.entries(t.tokens)) {
    if (!value) continue;
    style[`--${token}`] = isTokenName(value) ? `var(--${value})` : value;
  }
  if (t.radius !== undefined) style['--radius'] = `${t.radius}rem`;
  if (t.spacing !== undefined) style['--spacing'] = `${t.spacing}rem`;
  return style as CSSProperties;
};

/** The trial as text, to paste into a decision thread. */
export const trialAsText = (t: Trial, label: string): string => {
  const lines = [`Try · ${label}`];
  for (const [token, value] of Object.entries(t.tokens)) {
    if (value) lines.push(`  --${token}: ${isTokenName(value) ? `var(--${value})` : value};`);
  }
  if (t.radius !== undefined) lines.push(`  --radius: ${t.radius}rem;`);
  if (t.spacing !== undefined) lines.push(`  --spacing: ${t.spacing}rem;`);
  if (t.classes.trim()) lines.push(`  className: cn(…, '${t.classes.trim()}')`);
  const knobs = Object.entries(t.knobs);
  if (knobs.length) lines.push(`  props: ${knobs.map(([k, v]) => `${k}='${v}'`).join(' ')}`);
  return lines.join('\n');
};

/** "#rrggbb" to the dashboard's bare HSL form, "h s% l%". */
export const hexToHsl = (hex: string): string | null => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m?.[1]) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return `${Math.round(h)} ${Math.round(s * 1000) / 10}% ${Math.round(l * 1000) / 10}%`;
};

// ---- Which classes exist ------------------------------------------------------------------------
// Tailwind only builds the classes the source uses, so a typed class may have no CSS. The Try tab
// flags those instead of silently doing nothing.

let knownClasses: Set<string> | null = null;
const collectClasses = (): Set<string> => {
  const out = new Set<string>();
  const walk = (rules: CSSRuleList): void => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        for (const m of rule.selectorText.matchAll(/\.((?:\\.|[\w-])+)/g)) {
          if (m[1]) out.add(m[1].replace(/\\(.)/g, '$1'));
        }
      }
      if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules)
        walk((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules);
    } catch {
      // A cross-origin sheet (fonts): nothing of ours in it.
    }
  }
  return out;
};
export const unknownClasses = (classes: string): string[] => {
  knownClasses ??= collectClasses();
  const known = knownClasses;
  return classes
    .split(/\s+/)
    .filter(Boolean)
    .filter(c => known.has(c) === false);
};

/**
 * Merges the trial's classes onto the now render's root: the first element with a `data-slot`
 * (every @xyne/ui part has one), else the first element. Put back as it was when the trial changes.
 */
export const useTrialClasses = (root: RefObject<HTMLElement | null>, classes: string): void => {
  useLayoutEffect(() => {
    const host = root.current;
    const extra = classes.trim();
    if (!host || extra === '') return undefined;
    const target = host.querySelector<HTMLElement>('[data-slot]') ?? host.firstElementChild;
    if (!(target instanceof HTMLElement || target instanceof SVGElement)) return undefined;
    const original = target.getAttribute('class') ?? '';
    target.setAttribute('class', cn(original, extra));
    return () => target.setAttribute('class', original);
  });
};

// ---- Saved trials, per group ---------------------------------------------------------------------

const SAVED_KEY = 'components-playground:trials';
type Saved = Record<string, { name: string; trial: Trial }[]>;
const readSaved = (): Saved => {
  try {
    const raw = window.localStorage.getItem(SAVED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Saved) : {};
  } catch {
    return {};
  }
};

export const useSavedTrials = (
  key: string,
): {
  saved: { name: string; trial: Trial }[];
  save: (name: string, trial: Trial) => void;
  remove: (name: string) => void;
} => {
  const [all, setAll] = useState<Saved>(readSaved);
  useEffect(() => {
    try {
      window.localStorage.setItem(SAVED_KEY, JSON.stringify(all));
    } catch {
      // Not remembered: fine for a preview.
    }
  }, [all]);
  const save = useCallback(
    (name: string, trial: Trial) =>
      setAll(a => ({
        ...a,
        [key]: [...(a[key] ?? []).filter(s => s.name !== name), { name, trial }],
      })),
    [key],
  );
  const remove = useCallback(
    (name: string) => setAll(a => ({ ...a, [key]: (a[key] ?? []).filter(s => s.name !== name) })),
    [key],
  );
  return { saved: all[key] ?? [], save, remove };
};
