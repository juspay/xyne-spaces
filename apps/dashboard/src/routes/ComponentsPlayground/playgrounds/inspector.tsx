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
          getComputedStyle(el).pointerEvents === 'none' &&
          intersects(el.getBoundingClientRect(), topRect),
      )
    : [];
  const ordered = [...under].reverse();
  ordered.splice(1, 0, ...decorations);
  return ordered
    .map(el => ({ el, label: labelOf(el), states: statesOf(el), hits: tokensOf(el, tokens) }))
    .filter(l => l.hits.length > 0)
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
    document.addEventListener('pointermove', onMove);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey);
    return (): void => {
      cancelAnimationFrame(frame.current);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [pinned, onExit]);

  const top = hover?.layers[0]?.el ?? hover?.target ?? null;
  const rect = top?.getBoundingClientRect();
  const cardW = 320;
  const left = hover ? Math.min(hover.x + 16, window.innerWidth - cardW - 12) : 0;
  const cardTop = hover ? Math.min(hover.y + 16, window.innerHeight - 40) : 0;

  return createPortal(
    <>
      <div className='pointer-events-none fixed right-4 bottom-4 z-[100] rounded-md bg-foreground px-3 py-1.5 text-xs text-background shadow-lg'>
        Inspecting · hover a preview · click to {pinned ? 'unpin' : 'pin'} · Esc to{' '}
        {pinned ? 'unpin' : 'exit'}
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
            'pointer-events-none fixed z-[100] max-h-[70vh] overflow-hidden rounded-lg border border-border bg-popover text-xs text-popover-foreground shadow-xl',
            pinned && 'ring-2 ring-primary/40',
          )}
          style={{
            left,
            top: cardTop,
            width: cardW,
            transform:
              cardTop > window.innerHeight * 0.55 ? 'translateY(calc(-100% - 32px))' : undefined,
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
