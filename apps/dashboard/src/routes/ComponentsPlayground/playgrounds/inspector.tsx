import {
  ReactElement,
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/utils/classNames';

/**
 * Token inspector for the components playground. With Inspect on, hovering anything inside an
 * element marked `data-inspect-root` (every PreviewCanvas, and the variant grids) outlines it and
 * shows a card listing, for every layer under the pointer, which color token paints its fill,
 * text, border, outline, ring and underline bar. Click pins the card; Escape unpins.
 *
 * Tokens are found by matching computed colors against each token's value in the current theme,
 * preferring a token the element's classes name when several share a value. Colors that match no
 * token are reported as such, so hardcoded values stand out.
 *
 * Inspecting never changes a component's state: while it is on, everything inside an inspect root
 * ignores the pointer (so no :hover, :active or focus fires) and layers are found from their
 * bounding boxes. The picked element also gets one section per state its classes have rules for
 * (hover, focus-visible, pressed, open, checked, disabled, invalid, dark), read from the Tailwind
 * variant prefixes and resolved to the token's value in the current theme. No state is forced.
 */

// Token names to look for. The dashboard keeps raw values in --<name> (bare HSL numbers or hex).
const TOKENS = [
  'background',
  'foreground',
  'card',
  'popover',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'border',
  'input',
  'ring',
  'action-primary',
  'action-primary-foreground',
] as const;

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface TokenValue {
  name: string;
  raw: string;
  rgb: Rgba;
}

let canvasCtx: CanvasRenderingContext2D | null = null;
/** Any CSS color (rgb, oklab, hsl, hex) to sRGB bytes, via a 1px canvas. */
const toRgba = (color: string): Rgba | null => {
  if (!color || color === 'transparent' || color === 'none') return null;
  canvasCtx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!canvasCtx) return null;
  canvasCtx.clearRect(0, 0, 1, 1);
  canvasCtx.fillStyle = 'rgba(0,0,0,0)';
  canvasCtx.fillStyle = color;
  canvasCtx.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = canvasCtx.getImageData(0, 0, 1, 1).data;
  return a === 0 ? null : { r, g, b, a: Math.round((a / 255) * 100) / 100 };
};

const readTokens = (): TokenValue[] => {
  const root = getComputedStyle(document.documentElement);
  const out: TokenValue[] = [];
  for (const name of TOKENS) {
    const raw = root.getPropertyValue(`--${name}`).trim();
    if (!raw) continue;
    const css = /^[\d.]+\s+[\d.]+%\s+[\d.]+%/.test(raw) ? `hsl(${raw})` : raw;
    const rgb = toRgba(css);
    if (rgb) out.push({ name, raw, rgb });
  }
  return out;
};

interface TokenHit {
  /** What it paints: Fill, Text, Border, Outline, Ring, Underline bar. */
  role: string;
  token: string | null;
  /** Other tokens with the same value in this theme. */
  alsoEquals: string[];
  alpha: number;
  raw: string;
  css: string;
  note?: string;
}

const CLASS_PREFIX: Record<string, string[]> = {
  Fill: ['bg-'],
  Text: ['text-'],
  Border: ['border-'],
  Outline: ['outline-'],
  Ring: ['ring-'],
  Shadow: ['shadow-'],
  Underline: ['after:bg-', 'bg-'],
};

const match = (
  role: string,
  css: string,
  tokens: TokenValue[],
  className: string,
): TokenHit | null => {
  const c = toRgba(css);
  if (!c) return null;
  const close = tokens.filter(
    t =>
      Math.abs(t.rgb.r - c.r) <= 3 && Math.abs(t.rgb.g - c.g) <= 3 && Math.abs(t.rgb.b - c.b) <= 3,
  );
  const named = close.find(t =>
    (CLASS_PREFIX[role] ?? []).some(p =>
      new RegExp(`(^|[\\s:])${p.replace(/[-:]/g, m => `\\${m}`)}${t.name}(\\/|\\s|$)`).test(
        className,
      ),
    ),
  );
  const best = named ?? close[0] ?? null;
  return {
    role,
    token: best?.name ?? null,
    // When the element's classes name the token, it's certain; list look-alikes only when it isn't
    alsoEquals: named ? [] : close.filter(t => t !== best).map(t => t.name),
    alpha: c.a,
    raw: best?.raw ?? '',
    css,
  };
};

/** Box-shadow layers with a visible colour; a ring has no blur (Tailwind ring-*), a shadow does. */
const shadowLayers = (shadow: string): { color: string; ring: boolean }[] =>
  shadow === 'none'
    ? []
    : shadow
        .split(/,(?![^(]*\))/)
        .map(layer => {
          const l = layer.trim();
          const color =
            l.match(/^((?:rgba?|oklab|oklch|hsla?|lab|color)\([^)]*\)|#[\da-f]+)/i)?.[1] ?? '';
          const lengths = l.slice(color.length).trim().split(/\s+/);
          return { color, ring: lengths[2] === '0px' };
        })
        .filter(l => l.color);

const isBlackish = (css: string): boolean => {
  const c = toRgba(css);
  return !!c && c.r < 20 && c.g < 20 && c.b < 20;
};

const hasOwnText = (el: Element): boolean =>
  [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim());

const tokensOf = (el: HTMLElement, tokens: TokenValue[]): TokenHit[] => {
  const cs = getComputedStyle(el);
  const cls = typeof el.className === 'string' ? el.className : '';
  const hits: (TokenHit | null)[] = [match('Fill', cs.backgroundColor, tokens, cls)];
  if (hasOwnText(el)) hits.push(match('Text', cs.color, tokens, cls));
  if (parseFloat(cs.borderTopWidth) > 0) hits.push(match('Border', cs.borderTopColor, tokens, cls));
  if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0)
    hits.push(match('Outline', cs.outlineColor, tokens, cls));
  for (const layer of shadowLayers(cs.boxShadow)) {
    const hit = match(layer.ring ? 'Ring' : 'Shadow', layer.color, tokens, cls);
    if (hit && !hit.token && isBlackish(layer.color)) hit.note = 'black';
    hits.push(hit);
  }
  const after = getComputedStyle(el, '::after');
  if (after.content !== 'none' && after.display !== 'none' && parseFloat(after.opacity) > 0)
    hits.push(match('Underline', after.backgroundColor, tokens, cls));
  return hits.filter((h): h is TokenHit => h !== null);
};

// ---- per-state tokens, derived from the element's classes --------------------------------------

interface StateHit {
  role: string;
  /** Token name, or null for a colour that is not a token. */
  token: string | null;
  /** Resolved colour (null for non-colour rows such as opacity). */
  css: string | null;
  alpha: number;
  /** Colour as hex, or the plain value for non-colour rows. */
  value: string;
  note?: string;
}

interface StateGroup {
  key: string;
  label: string;
  hits: StateHit[];
}

const STATE_DEFS: { key: string; label: string; re: RegExp }[] = [
  { key: 'hover', label: 'hover', re: /hover/ },
  { key: 'focus', label: 'focus-visible', re: /focus/ },
  {
    key: 'pressed',
    label: 'active / pressed',
    re: /pressed|^active$|group-active|data-active|\[state=on\]|data-on/,
  },
  { key: 'open', label: 'open', re: /expanded|open/ },
  { key: 'checked', label: 'checked / selected', re: /checked|selected/ },
  { key: 'disabled', label: 'disabled', re: /disabled/ },
  { key: 'invalid', label: 'invalid', re: /invalid/ },
  { key: 'dark', label: 'dark mode', re: /^dark$/ },
];

const UTILITY_ROLES: [string, string][] = [
  ['bg-', 'Fill'],
  ['text-', 'Text'],
  ['border-', 'Border'],
  ['outline-', 'Outline'],
  ['ring-', 'Ring'],
  ['shadow-', 'Shadow'],
  ['fill-', 'Icon fill'],
  ['stroke-', 'Icon stroke'],
  ['opacity-', 'Opacity'],
];

/** Split on a separator that sits outside [...] and (...). */
const splitTop = (s: string, isSep: (ch: string) => boolean): string[] => {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    if (depth === 0 && isSep(ch)) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.filter(Boolean);
};

const toHex = (c: Rgba): string =>
  `#${[c.r, c.g, c.b].map(n => n.toString(16).padStart(2, '0')).join('')}`;

/** A token's colour in the current theme, from its --name on the root. */
const tokenRgb = (name: string): { raw: string; rgb: Rgba } | null => {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  if (!raw) return null;
  const rgb = toRgba(/^[\d.]+\s+[\d.]+%\s+[\d.]+%/.test(raw) ? `hsl(${raw})` : raw);
  return rgb ? { raw, rgb } : null;
};

const stateHitOf = (utility: string): StateHit | null => {
  const u = utility.replace(/^[!-]/, '');
  const found = UTILITY_ROLES.find(([prefix]) => u.startsWith(prefix));
  if (!found) return null;
  const [prefix, role] = found;
  const body = u.slice(prefix.length);
  if (role === 'Opacity') {
    const n = parseFloat(body);
    return Number.isNaN(n) ? null : { role, token: null, css: null, alpha: 1, value: `${n}%` };
  }
  const slash = splitTop(body, ch => ch === '/');
  const name = slash[0] ?? '';
  const alphaPart = slash[1];
  const alpha = alphaPart && /^\d+$/.test(alphaPart) ? Number(alphaPart) / 100 : 1;
  if (name.startsWith('[')) {
    const inner = name.slice(1, -1);
    const viaVar = inner.match(/^(?:var\()?--([\w-]+)\)?$/)?.[1];
    if (viaVar) {
      const t = tokenRgb(viaVar);
      if (!t) return null;
      return { role, token: viaVar, css: toHex(t.rgb), alpha, value: toHex(t.rgb) };
    }
    const c = toRgba(inner);
    return c
      ? { role, token: null, css: toHex(c), alpha: c.a, value: toHex(c), note: 'hardcoded' }
      : null;
  }
  const t = tokenRgb(name);
  if (!t) return null;
  return { role, token: name, css: toHex(t.rgb), alpha, value: toHex(t.rgb) };
};

/** Token per property for each state the element's classes have rules for. */
const stateGroupsOf = (el: HTMLElement): StateGroup[] => {
  const cls = typeof el.className === 'string' ? el.className : '';
  const groups = new Map<string, StateHit[]>();
  const seen = new Set<string>();
  for (const cn of splitTop(cls, ch => /\s/.test(ch))) {
    const parts = splitTop(cn, ch => ch === ':');
    const utility = parts[parts.length - 1] ?? '';
    const variants = parts.slice(0, -1).map(v => v.toLowerCase());
    if (variants.length === 0) continue;
    let key: string | null = null;
    for (const def of STATE_DEFS) {
      if (def.key === 'dark') continue;
      if (variants.some(v => def.re.test(v))) {
        key = def.key;
        break;
      }
    }
    key ??= variants.includes('dark') ? 'dark' : null;
    if (!key || seen.has(cn)) continue;
    seen.add(cn);
    const hit = stateHitOf(utility);
    if (!hit) continue;
    const withNote =
      key !== 'dark' && variants.includes('dark') ? { ...hit, note: 'dark only' } : hit;
    groups.set(key, [...(groups.get(key) ?? []), withNote]);
  }
  return STATE_DEFS.flatMap(def => {
    const hits = groups.get(def.key);
    return hits ? [{ key: def.key, label: def.label, hits }] : [];
  });
};

const labelOf = (el: HTMLElement): string => {
  if (el.hasAttribute('data-inspect-root')) return 'preview canvas';
  const slot = el.getAttribute('data-slot');
  if (slot) return slot;
  const role = el.getAttribute('role');
  return role ? `${el.tagName.toLowerCase()} [${role}]` : el.tagName.toLowerCase();
};

const statesOf = (el: HTMLElement): string[] => {
  const s: string[] = [];
  if (el.hasAttribute('data-active') || el.getAttribute('aria-selected') === 'true')
    s.push('active');
  if (el.matches(':hover')) s.push('hover');
  if (el.matches(':focus-visible')) s.push('focus');
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true')
    s.push('disabled');
  const variant = el.getAttribute('data-variant');
  if (variant) s.push(`variant ${variant}`);
  const size = el.getAttribute('data-size');
  if (size) s.push(`size ${size}`);
  return s;
};

interface Layer {
  el: HTMLElement;
  label: string;
  states: string[];
  hits: TokenHit[];
  /** Per-state tokens from the classes; only filled for the topmost layer. */
  stateGroups: StateGroup[];
}

const isPart = (el: HTMLElement, root: Element): boolean =>
  el === root || el.hasAttribute('data-slot') || el.hasAttribute('role');

const intersects = (a: DOMRect, b: DOMRect): boolean =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * Component parts under the point, deepest first, plus decorations that ignore the pointer
 * (sliding indicators, bars) wherever they overlap the hovered part.
 */
const layersAt = (root: Element, x: number, y: number, tokens: TokenValue[]): Layer[] => {
  const all = [root, ...root.querySelectorAll('*')].filter(
    (el): el is HTMLElement => el instanceof HTMLElement && isPart(el, root),
  );
  const under = all.filter(el => {
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    );
  });
  const top = under[under.length - 1];
  const topRect = top?.getBoundingClientRect();
  const decorations = topRect
    ? all.filter(
        el =>
          !under.includes(el) &&
          ['absolute', 'fixed'].includes(getComputedStyle(el).position) &&
          intersects(el.getBoundingClientRect(), topRect),
      )
    : [];
  const ordered = [...under].reverse();
  ordered.splice(1, 0, ...decorations);
  return ordered
    .map((el, i) => ({
      el,
      label: labelOf(el),
      states: statesOf(el),
      hits: tokensOf(el, tokens),
      stateGroups: i === 0 ? stateGroupsOf(el) : [],
    }))
    .filter(l => l.hits.length > 0 || l.stateGroups.length > 0)
    .slice(0, 5);
};

// ---------------------------------------------------------------------------------------------

interface InspectorState {
  enabled: boolean;
  setEnabled: (v: boolean) => void;
}

const InspectorContext = createContext<InspectorState>({ enabled: false, setEnabled: () => {} });

export const useInspector = (): InspectorState => useContext(InspectorContext);

export const InspectorProvider = ({ children }: { children: ReactNode }): ReactElement => {
  const [enabled, setEnabled] = useState(false);
  const value = useMemo(() => ({ enabled, setEnabled }), [enabled]);
  return (
    <InspectorContext.Provider value={value}>
      {children}
      {enabled && <InspectorLayer onExit={() => setEnabled(false)} />}
    </InspectorContext.Provider>
  );
};

interface Hover {
  x: number;
  y: number;
  target: HTMLElement;
  layers: Layer[];
}

const InspectorLayer = ({ onExit }: { onExit: () => void }): ReactElement => {
  const [hover, setHover] = useState<Hover | null>(null);
  const [pinned, setPinned] = useState(false);
  const tokensRef = useRef<TokenValue[]>([]);
  const frame = useRef(0);

  const refreshTokens = useCallback(() => {
    tokensRef.current = readTokens();
  }, []);

  useEffect(() => {
    refreshTokens();
    const obs = new MutationObserver(refreshTokens);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    return (): void => obs.disconnect();
  }, [refreshTokens]);

  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      if (pinned) return;
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const root = el?.closest('[data-inspect-root]');
        if (!el || !root) {
          setHover(null);
          return;
        }
        setHover({
          x: e.clientX,
          y: e.clientY,
          target: el as HTMLElement,
          layers: layersAt(root, e.clientX, e.clientY, tokensRef.current),
        });
      });
    };
    const onClick = (e: MouseEvent): void => {
      const root = (e.target as Element | null)?.closest('[data-inspect-root]');
      if (!root) {
        if (pinned) setPinned(false);
        return;
      }
      // While inspecting, a click pins the card instead of activating the component.
      e.preventDefault();
      e.stopPropagation();
      setPinned(p => !p);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (pinned) setPinned(false);
      else onExit();
    };
    // Keep the inspected component at rest: no focus or press from the pointer either.
    const onDown = (e: Event): void => {
      if ((e.target as Element | null)?.closest('[data-inspect-root]')) e.preventDefault();
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey);
    return (): void => {
      cancelAnimationFrame(frame.current);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [pinned, onExit]);

  const top = hover?.layers[0]?.el ?? hover?.target ?? null;
  const rect = top?.getBoundingClientRect();
  const cardW = 360;
  // Beside the inspected element (never over it), full height so every state section fits.
  const gapRight = rect ? rect.right + 12 : (hover?.x ?? 0) + 16;
  const fitsRight = gapRight + cardW <= window.innerWidth - 8;
  const left = fitsRight
    ? gapRight
    : Math.max(8, (rect ? rect.left : (hover?.x ?? 0)) - 12 - cardW);

  return createPortal(
    <>
      <style>{'[data-inspect-root] * { pointer-events: none !important; }'}</style>
      <div className='pointer-events-none fixed right-4 bottom-4 z-[100] rounded-md bg-foreground px-3 py-1.5 text-xs text-background shadow-lg'>
        Inspecting · hover a preview (states stay at rest) · click to {pinned ? 'unpin' : 'pin'} ·
        Esc to {pinned ? 'unpin' : 'exit'}
      </div>
      {rect && (
        <div
          className='pointer-events-none fixed z-[99] rounded-[3px] outline-2 outline-primary'
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
        />
      )}
      {hover && hover.layers.length > 0 && (
        <div
          className={cn(
            'pointer-events-none fixed z-[100] overflow-hidden rounded-lg border border-border bg-popover text-xs text-popover-foreground shadow-xl',
            pinned && 'ring-2 ring-primary/40',
          )}
          style={{
            left,
            top: 8,
            width: cardW,
            maxHeight: window.innerHeight - 16,
          }}
        >
          {hover.layers.map((layer, i) => (
            <div key={i} className={cn('px-3 py-2', i > 0 && 'border-t border-border')}>
              <div className='mb-1.5 flex flex-wrap items-center gap-1.5'>
                <span className='font-mono text-[11px] font-semibold text-foreground'>
                  {layer.label}
                </span>
                {layer.states.map(s => (
                  <span
                    key={s}
                    className='rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground'
                  >
                    {s}
                  </span>
                ))}
              </div>
              <div className='flex flex-col gap-1'>
                {layer.hits.map((h, j) => (
                  <div key={j} className='flex items-center gap-2'>
                    <span className='w-[78px] shrink-0 text-muted-foreground'>{h.role}</span>
                    <span
                      className='inline-block size-3.5 shrink-0 rounded-sm border border-border'
                      style={{ background: h.css }}
                    />
                    {h.token ? (
                      <span className='min-w-0 truncate'>
                        <code className='font-mono text-[11px] text-foreground'>--{h.token}</code>
                        {h.alpha < 1 && (
                          <span className='text-muted-foreground'>
                            {' '}
                            at {Math.round(h.alpha * 100)}%
                          </span>
                        )}
                        {h.alsoEquals.length > 0 && (
                          <span className='text-muted-foreground'>
                            {' '}
                            (= {h.alsoEquals.join(', ')})
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className='text-amber-600'>
                        {h.note ? `${h.note}, ` : ''}not a token
                      </span>
                    )}
                  </div>
                ))}
              </div>
              {layer.stateGroups.map(g => (
                <div key={g.key} className='mt-2 border-t border-dashed border-border pt-1.5'>
                  <div className='mb-1 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase'>
                    {g.label}
                  </div>
                  <div className='flex flex-col gap-1'>
                    {g.hits.map((h, j) => (
                      <div key={j} className='flex items-center gap-2'>
                        <span className='w-[78px] shrink-0 text-muted-foreground'>{h.role}</span>
                        {h.css ? (
                          <span
                            className='inline-block size-3.5 shrink-0 rounded-sm border border-border'
                            style={{ background: h.css, opacity: h.alpha }}
                          />
                        ) : (
                          <span className='size-3.5 shrink-0' />
                        )}
                        <span className='min-w-0 truncate'>
                          {h.token ? (
                            <code className='font-mono text-[11px] text-foreground'>
                              --{h.token}
                            </code>
                          ) : h.css ? (
                            <span className='text-amber-600'>not a token</span>
                          ) : null}
                          <span className='text-muted-foreground'>
                            {h.token || h.css ? ' ' : ''}
                            {h.alpha < 1 && h.css ? `at ${Math.round(h.alpha * 100)}% · ` : ''}
                            {h.value}
                            {h.note ? ` · ${h.note}` : ''}
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </>,
    document.body,
  );
};

/** Header toggle for the inspector. */
export const InspectToggle = (): ReactElement => {
  const { enabled, setEnabled } = useInspector();
  return (
    <button
      type='button'
      aria-pressed={enabled}
      onClick={() => setEnabled(!enabled)}
      data-track-category='ComponentsPlayground'
      data-track-name='Toggle inspector'
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium transition-colors',
        enabled
          ? 'border-primary/50 bg-primary/10 text-foreground'
          : 'border-border text-muted-foreground hover:text-foreground',
      )}
    >
      <svg
        viewBox='0 0 16 16'
        className='size-4'
        aria-hidden
        fill='none'
        stroke='currentColor'
        strokeWidth='1.5'
      >
        <path d='M3 2.5l9 4-4 1.5L6.5 12z' strokeLinejoin='round' />
      </svg>
      Inspect tokens
    </button>
  );
};
