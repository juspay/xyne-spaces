import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Canvas } from '../controls';

/**
 * Workbench state. What is shown lives in the URL (`?c=<component>&s=<story>&m=<mode>`), so any
 * view can be linked. How it is shown (panes, canvas, zoom) and what was reviewed are the viewer's
 * own, kept in localStorage.
 */

export const MODES = ['before', 'now', 'side', 'overlay', 'strobe'] as const;
export type Mode = (typeof MODES)[number];
export const MODE_LABEL: Record<Mode, string> = {
  before: 'Before',
  now: 'Now',
  side: 'Side by side',
  overlay: 'Overlay',
  strobe: 'Strobe',
};

/** Story ids that aren't a group. */
export const OVERVIEW = 'overview';
export const BEHAVIOUR = 'behaviour';
export const DECISIONS = 'decisions';
export const WORKBENCH = 'page';

export interface ViewParams {
  component: string | null;
  story: string;
  mode: Mode;
}

export const useViewParams = (): [
  ViewParams,
  (next: Partial<ViewParams>, opts?: { replace?: boolean }) => void,
] => {
  const [params, setParams] = useSearchParams();
  const view = useMemo<ViewParams>(() => {
    const m = params.get('m');
    return {
      component: params.get('c'),
      story: params.get('s') ?? OVERVIEW,
      mode: (MODES as readonly string[]).includes(m ?? '') ? (m as Mode) : 'side',
    };
  }, [params]);
  const go = useCallback(
    (next: Partial<ViewParams>, opts?: { replace?: boolean }) => {
      const v = { ...view, ...next };
      const out: Record<string, string> = {};
      if (v.component) out['c'] = v.component;
      if (v.story && v.story !== OVERVIEW) out['s'] = v.story;
      if (v.mode !== 'side') out['m'] = v.mode;
      setParams(out, { replace: opts?.replace ?? false });
    },
    [view, setParams],
  );
  return [view, go];
};

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export { ZOOMS };

export interface Prefs {
  sidebar: boolean;
  panel: 'right' | 'bottom' | 'hidden';
  canvas: Canvas;
  zoom: number;
  bothThemes: boolean;
  outline: boolean;
  /** Overlay mode: how opaque the now layer is, 0–100, and whether to blend by difference. */
  overlayOpacity: number;
  overlayDiff: boolean;
  /** The group page's advanced tools (compare modes, themes, outline, zoom, Try, Tokens). */
  tools: boolean;
}

const PREFS_KEY = 'components-playground:workbench';
const DEFAULT_PREFS: Prefs = {
  sidebar: true,
  panel: 'right',
  canvas: 'background',
  zoom: 1,
  bothThemes: false,
  outline: false,
  overlayOpacity: 50,
  overlayDiff: true,
  tools: false,
};

const readJson = <T>(key: string, fallback: T): T => {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? { ...fallback, ...(JSON.parse(raw) as Partial<T>) } : fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key: string, value: unknown): void => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the preference just isn't remembered.
  }
};

export const usePrefs = (): [Prefs, (patch: Partial<Prefs>) => void] => {
  const [prefs, setPrefs] = useState<Prefs>(() => readJson(PREFS_KEY, DEFAULT_PREFS));
  useEffect(() => writeJson(PREFS_KEY, prefs), [prefs]);
  const update = useCallback((patch: Partial<Prefs>) => setPrefs(p => ({ ...p, ...patch })), []);
  return [prefs, update];
};

/** Groups the viewer ticked as reviewed, as "component/group". */
const REVIEWED_KEY = 'components-playground:reviewed';
export const useReviewed = (): {
  isReviewed: (component: string, group: string) => boolean;
  toggle: (component: string, group: string) => void;
  count: (component: string, groups: readonly { id: string }[]) => number;
} => {
  const [set, setSet] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(REVIEWED_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  useEffect(() => writeJson(REVIEWED_KEY, set), [set]);
  const isReviewed = useCallback((c: string, g: string) => set.includes(`${c}/${g}`), [set]);
  const toggle = useCallback(
    (c: string, g: string) =>
      setSet(s =>
        s.includes(`${c}/${g}`) ? s.filter(x => x !== `${c}/${g}`) : [...s, `${c}/${g}`],
      ),
    [],
  );
  const count = useCallback(
    (c: string, groups: readonly { id: string }[]) =>
      groups.filter(g => set.includes(`${c}/${g.id}`)).length,
    [set],
  );
  return { isReviewed, toggle, count };
};
