import { ReactElement, ReactNode, useMemo } from 'react';
import { REQUIRED_TOKENS } from '@xyne/ui/contract';
import { cn } from '@/utils/classNames';
import globalCss from '@/global.css?raw';
import type { PlaygroundProps } from '../registry';
import { COMPONENT_TOKENS, ComponentUse, usesByToken } from './componentTokens';
import {
  DataTable,
  PageSection,
  Rgba,
  THEMES,
  Tag,
  Td,
  ThemeId,
  ThemeProbes,
  contrast,
  over,
  rawVar,
  resolveColor,
  toHex,
  useCurrentTheme,
  useThemeProbes,
} from './live';

/**
 * Foundations · Color tokens. Token names come from the dashboard's global.css (every --color-*
 * in its @theme blocks, which never reach the page because they're declared `reference`) and from
 * @xyne/ui's contract.ts. Values are resolved live in hidden probes, one per theme, so all three
 * themes show at once.
 */

interface ThemeToken {
  /** without the --color- prefix */
  name: string;
  /** what a utility compiles to, e.g. hsl(var(--border)) */
  expr: string;
}

/** Every --color-* declared in an @theme block of the dashboard's global.css. */
const parseThemeColors = (css: string): ThemeToken[] => {
  const out = new Map<string, string>();
  const open = /@theme[^{]*\{/g;
  while (open.exec(css)) {
    let depth = 1;
    let i = open.lastIndex;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      i += 1;
    }
    const body = css.slice(open.lastIndex, i - 1);
    for (const d of body.matchAll(/^\s*--color-([\w-]+)\s*:\s*([^;]+);/gm)) {
      if (d[1] && d[2]) out.set(d[1], d[2].trim());
    }
    open.lastIndex = i;
  }
  return [...out].map(([name, expr]) => ({ name, expr }));
};

const THEME_TOKENS = parseThemeColors(globalCss);
const EXPR = new Map(THEME_TOKENS.map(t => [t.name, t.expr]));
const exprOf = (name: string): string => EXPR.get(name) ?? `var(--color-${name})`;

const CONTRACT_COLORS = Object.entries(REQUIRED_TOKENS)
  .filter(([k]) => k.startsWith('--color-'))
  .map(([k, note]) => ({ name: k.slice('--color-'.length), note }));
const CONTRACT_NAMES = new Set(CONTRACT_COLORS.map(c => c.name));

/** The raw custom property a token wraps, e.g. --border in hsl(var(--border)). */
const innerVar = (expr: string): string | null => expr.match(/var\((--[\w-]+)/)?.[1] ?? null;

interface Resolved {
  color: Rgba | null;
  raw: string;
}
type Values = Record<ThemeId, Map<string, Resolved>>;

const resolveAll = (probes: ThemeProbes, names: string[]): Values => {
  const out = {} as Values;
  for (const t of THEMES) {
    const probe = probes[t.id];
    const map = new Map<string, Resolved>();
    if (probe) {
      for (const name of names) {
        const expr = exprOf(name);
        const inner = innerVar(expr);
        map.set(name, {
          color: resolveColor(probe, expr),
          raw: inner ? rawVar(probe, inner) : expr,
        });
      }
    }
    out[t.id] = map;
  }
  return out;
};

// ---- Groups for the tokens outside the contract ------------------------------------------------

const PALETTE = /^xyne-(gray|primary|purple|orange|red|green|yellow)-\d+$/;
const GROUP_LABELS: Record<string, string> = {
  semantic: 'Other shadcn-style semantic tokens',
  action: 'Action',
  sidebar: 'Sidebar',
  desk: 'Desk',
  status: 'Workflow status',
  stage: 'Stages',
  activity: 'Activity and chat',
  claw: 'Claw',
  xyne: 'Xyne semantic (Ask AI panel)',
};
const groupOf = (name: string): string => {
  if (name.startsWith('xyne-')) return 'xyne';
  const head = name.split('-')[0] ?? '';
  if (head === 'chat') return 'activity';
  return head in GROUP_LABELS ? head : 'semantic';
};

const OTHERS = THEME_TOKENS.filter(t => !CONTRACT_NAMES.has(t.name));
const PALETTE_TOKENS = OTHERS.filter(t => PALETTE.test(t.name));
const GROUPED: [string, ThemeToken[]][] = ((): [string, ThemeToken[]][] => {
  const g = new Map<string, ThemeToken[]>();
  for (const t of OTHERS) {
    if (PALETTE.test(t.name)) continue;
    const key = groupOf(t.name);
    g.set(key, [...(g.get(key) ?? []), t]);
  }
  const order = Object.keys(GROUP_LABELS);
  return [...g].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
})();

// ---- Pieces -------------------------------------------------------------------------------------

const css = (c: Rgba): string => `rgb(${c.r} ${c.g} ${c.b} / ${c.a})`;

const Swatch = ({
  value,
  compact,
}: {
  value?: Resolved | undefined;
  compact?: boolean | undefined;
}): ReactElement => {
  if (!value?.color) return <span className='text-muted-foreground'>not set</span>;
  return (
    <span className='inline-flex items-center gap-2' title={value.raw}>
      <span
        className={cn(
          'inline-block shrink-0 rounded-sm border border-border bg-[conic-gradient(var(--color-muted)_25%,transparent_0_50%,var(--color-muted)_0_75%,transparent_0)] bg-size-[8px_8px]',
          compact ? 'size-4' : 'size-6',
        )}
      >
        <span
          className='block size-full rounded-[inherit]'
          style={{ background: css(value.color) }}
        />
      </span>
      <span className='flex flex-col font-mono text-[11px] leading-tight'>
        <span className='text-foreground'>{toHex(value.color)}</span>
        {!compact && value.raw && <span className='text-muted-foreground'>{value.raw}</span>}
      </span>
    </span>
  );
};

const UsedBy = ({ uses }: { uses: ComponentUse[] | undefined }): ReactElement =>
  uses?.length ? (
    <div className='flex flex-col gap-1.5'>
      {uses.map(u => (
        <div key={u.component} className='flex flex-col gap-0.5'>
          <span className='font-medium text-foreground'>{u.component}</span>
          {u.uses.map(x => (
            <span key={x} className='text-muted-foreground'>
              {x}
            </span>
          ))}
          {u.dormant && <span className='text-muted-foreground italic'>Dormant: {u.dormant}</span>}
        </div>
      ))}
    </div>
  ) : (
    <span className='text-muted-foreground'>No @xyne/ui component yet</span>
  );

const themeHead = (current: string): string[] =>
  THEMES.map(t => `${t.label}${t.id === current ? ' · current' : ''}`);

const ThemeCells = ({
  values,
  name,
  current,
  compact,
}: {
  values: Values | null;
  name: string;
  current: string;
  compact?: boolean | undefined;
}): ReactElement => (
  <>
    {THEMES.map(t => (
      <Td
        key={t.id}
        className={cn(
          'whitespace-nowrap',
          t.id === current && 'bg-primary/5 outline-1 -outline-offset-1 outline-primary/30',
        )}
      >
        <Swatch value={values?.[t.id].get(name)} compact={compact} />
      </Td>
    ))}
  </>
);

// ---- Contrast -----------------------------------------------------------------------------------

interface Layer {
  token: string;
  alpha?: number;
}
const PAIRS: { fg: Layer; bg: Layer; kind: 'text' | 'ui' | 'decorative'; use: string }[] = [
  {
    fg: { token: 'foreground' },
    bg: { token: 'background' },
    kind: 'text',
    use: 'Body text; active tab text',
  },
  {
    fg: { token: 'muted-foreground' },
    bg: { token: 'background' },
    kind: 'text',
    use: 'Quiet text; inactive tabs',
  },
  {
    fg: { token: 'foreground' },
    bg: { token: 'muted' },
    kind: 'text',
    use: 'Outline and ghost Button hover',
  },
  {
    fg: { token: 'muted-foreground' },
    bg: { token: 'muted' },
    kind: 'text',
    use: 'Quiet text on muted surfaces',
  },
  {
    fg: { token: 'primary-foreground' },
    bg: { token: 'primary' },
    kind: 'text',
    use: 'Default Button',
  },
  {
    fg: { token: 'primary-foreground' },
    bg: { token: 'primary', alpha: 0.8 },
    kind: 'text',
    use: 'Default Button hover (primary at 80%)',
  },
  {
    fg: { token: 'secondary-foreground' },
    bg: { token: 'secondary' },
    kind: 'text',
    use: 'Secondary Button',
  },
  {
    fg: { token: 'foreground' },
    bg: { token: 'accent' },
    kind: 'text',
    use: 'Tabs default: active tab (animated)',
  },
  {
    fg: { token: 'accent-foreground' },
    bg: { token: 'accent' },
    kind: 'text',
    use: 'Tabs default: active tab (static)',
  },
  {
    fg: { token: 'destructive' },
    bg: { token: 'destructive', alpha: 0.1 },
    kind: 'text',
    use: 'Destructive Button (tint at 10%)',
  },
  { fg: { token: 'primary' }, bg: { token: 'background' }, kind: 'text', use: 'Link Button text' },
  {
    fg: { token: 'primary' },
    bg: { token: 'background' },
    kind: 'ui',
    use: 'Tabs line: active bar',
  },
  {
    fg: { token: 'ring' },
    bg: { token: 'background' },
    kind: 'ui',
    use: 'Focus border on every control',
  },
  {
    fg: { token: 'border' },
    bg: { token: 'background' },
    kind: 'decorative',
    use: 'Outline Button border, dividers',
  },
  { fg: { token: 'card-foreground' }, bg: { token: 'card' }, kind: 'text', use: 'Dashboard cards' },
  {
    fg: { token: 'popover-foreground' },
    bg: { token: 'popover' },
    kind: 'text',
    use: 'Dashboard popovers and menus',
  },
];
const PAIR_TOKENS = [...new Set(PAIRS.flatMap(p => [p.fg.token, p.bg.token]).concat('background'))];

const layerLabel = (l: Layer): string =>
  `${l.token}${l.alpha !== undefined ? `/${Math.round(l.alpha * 100)}` : ''}`;

const Verdict = ({
  ratio,
  kind,
}: {
  ratio: number;
  kind: (typeof PAIRS)[number]['kind'];
}): ReactNode => {
  if (kind === 'decorative') return <span className='text-muted-foreground'>no minimum</span>;
  const [label, tone] =
    kind === 'ui'
      ? ratio >= 3
        ? ['AA', 'ok']
        : ['Below 3:1', 'bad']
      : ratio >= 7
        ? ['AAA', 'ok']
        : ratio >= 4.5
          ? ['AA', 'ok']
          : ratio >= 3
            ? ['AA large only', 'warn']
            : ['Fails', 'bad'];
  return (
    <span
      className={cn(
        'rounded-full px-1.5 py-px text-[10px] font-medium',
        tone === 'ok' && 'bg-status-success/10 text-status-success',
        tone === 'warn' && 'bg-status-pending/10 text-status-pending',
        tone === 'bad' && 'bg-destructive/10 text-destructive',
      )}
    >
      {label}
    </span>
  );
};

const ContrastCell = ({
  values,
  theme,
  pair,
  current,
}: {
  values: Values | null;
  theme: ThemeId;
  pair: (typeof PAIRS)[number];
  current: boolean;
}): ReactElement => {
  const map = values?.[theme];
  const base = map?.get('background')?.color;
  const bgRaw = map?.get(pair.bg.token)?.color;
  const fgRaw = map?.get(pair.fg.token)?.color;
  const cellClass = cn(current && 'bg-primary/5 outline-1 -outline-offset-1 outline-primary/30');
  if (!base || !bgRaw || !fgRaw) return <Td className={cellClass}>–</Td>;
  const page = over(base, { r: 255, g: 255, b: 255, a: 1 });
  const bg = over({ ...bgRaw, a: bgRaw.a * (pair.bg.alpha ?? 1) }, page);
  const fg = over({ ...fgRaw, a: fgRaw.a * (pair.fg.alpha ?? 1) }, bg);
  const ratio = contrast(fg, bg);
  return (
    <Td className={cellClass}>
      <div className='flex items-center gap-2.5'>
        <span
          className='inline-flex h-8 w-12 shrink-0 items-center justify-center rounded-md border border-border text-sm font-medium'
          style={{ background: css(bg), color: css(fg) }}
        >
          {pair.kind === 'text' ? (
            'Aa'
          ) : (
            <span className='block h-0.5 w-6' style={{ background: css(fg) }} />
          )}
        </span>
        <span className='flex flex-col items-start gap-0.5'>
          <span className='font-mono text-[11px] text-foreground'>{ratio.toFixed(2)}:1</span>
          <Verdict ratio={ratio} kind={pair.kind} />
        </span>
      </div>
    </Td>
  );
};

// ---- Page ---------------------------------------------------------------------------------------

export const ColorTokensPage = (_props: PlaygroundProps): ReactElement => {
  const { probes, probeEl } = useThemeProbes();
  const current = useCurrentTheme();
  const uses = useMemo(usesByToken, []);

  const others = OTHERS;
  const palette = PALETTE_TOKENS;
  const grouped = GROUPED;

  const values = useMemo(
    () =>
      probes
        ? resolveAll(probes, [
            ...new Set([
              ...CONTRACT_COLORS.map(c => c.name),
              ...THEME_TOKENS.map(t => t.name),
              ...PAIR_TOKENS,
            ]),
          ])
        : null,
    [probes],
  );

  // Tokens a component reads that the contract doesn't list: the check script won't catch them
  const offContract = COMPONENT_TOKENS.flatMap(c =>
    c.tokens.filter(t => !CONTRACT_NAMES.has(t.token)).map(t => `${c.component}: --${t.token}`),
  );
  const missingInHost = CONTRACT_COLORS.filter(c => !EXPR.has(c.name)).map(c => c.name);

  return (
    <div className='flex max-w-[1400px] flex-col gap-10'>
      {probeEl}
      <PageSection
        title='Contract tokens'
        description={
          <>
            The color names @xyne/ui requires (<code>packages/xyne-ui/src/tokens/contract.ts</code>
            ). The package owns the names; each host owns the values. Hover a value for the raw
            value the theme sets. The current theme&apos;s column is outlined.
          </>
        }
      >
        {(offContract.length > 0 || missingInHost.length > 0) && (
          <div className='rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-xs text-foreground'>
            {offContract.length > 0 && (
              <div>
                Components read tokens the contract doesn&apos;t list: {offContract.join(', ')}
              </div>
            )}
            {missingInHost.length > 0 && (
              <div>The dashboard doesn&apos;t declare: {missingInHost.join(', ')}</div>
            )}
          </div>
        )}
        <DataTable
          head={['Token', 'Contract says', 'Component parts that read it', ...themeHead(current)]}
        >
          {CONTRACT_COLORS.map(c => (
            <tr key={c.name} className='align-top'>
              <Td mono className='align-top whitespace-nowrap'>
                --color-{c.name}
                <div className='mt-0.5 font-sans text-muted-foreground'>{exprOf(c.name)}</div>
              </Td>
              <Td className='max-w-52 align-top text-muted-foreground'>{c.note}</Td>
              <Td className='min-w-56 align-top'>
                <UsedBy uses={uses.get(c.name)} />
              </Td>
              <ThemeCells values={values} name={c.name} current={current} />
            </tr>
          ))}
        </DataTable>
      </PageSection>

      <PageSection
        title='Contrast'
        description={
          <>
            Foreground and background pairs the components draw, with the WCAG 2 contrast ratio in
            each theme. Text needs 4.5:1 (3:1 at large sizes); a control&apos;s bar or focus border
            needs 3:1 against the page. Translucent fills are measured over the page background.
          </>
        }
      >
        <DataTable head={['Foreground on background', 'Where', ...themeHead(current)]}>
          {PAIRS.map((p, i) => (
            <tr key={i}>
              <Td mono className='whitespace-nowrap'>
                {layerLabel(p.fg)} <span className='text-muted-foreground'>on</span>{' '}
                {layerLabel(p.bg)}
              </Td>
              <Td className='text-muted-foreground'>
                {p.use}
                {p.kind !== 'text' && (
                  <span className='ml-1.5'>
                    <Tag>{p.kind === 'ui' ? 'non-text' : 'decorative'}</Tag>
                  </span>
                )}
              </Td>
              {THEMES.map(t => (
                <ContrastCell
                  key={t.id}
                  values={values}
                  theme={t.id}
                  pair={p}
                  current={t.id === current}
                />
              ))}
            </tr>
          ))}
        </DataTable>
      </PageSection>

      <PageSection
        title='Other color tokens in the dashboard'
        description={
          <>
            Every other <code>--color-*</code> in <code>apps/dashboard/src/global.css</code>,{' '}
            {others.length} in all. No @xyne/ui component reads these; they&apos;re the
            dashboard&apos;s own.
          </>
        }
      >
        <div className='flex flex-col gap-6'>
          {grouped.map(([key, tokens]) => (
            <div key={key} className='flex flex-col gap-2'>
              <h3 className='text-xs font-semibold text-foreground'>
                {GROUP_LABELS[key]}{' '}
                <span className='font-normal text-muted-foreground'>{tokens.length}</span>
              </h3>
              <DataTable head={['Token', 'Compiles to', ...themeHead(current)]}>
                {tokens.map(t => (
                  <tr key={t.name}>
                    <Td mono className='whitespace-nowrap'>
                      --color-{t.name}
                    </Td>
                    <Td mono className='max-w-72 truncate text-muted-foreground'>
                      <span title={t.expr}>{t.expr}</span>
                    </Td>
                    <ThemeCells values={values} name={t.name} current={current} compact />
                  </tr>
                ))}
              </DataTable>
            </div>
          ))}

          <div className='flex flex-col gap-2'>
            <h3 className='text-xs font-semibold text-foreground'>
              Xyne palette{' '}
              <span className='font-normal text-muted-foreground'>{palette.length}</span>
            </h3>
            <p className='text-xs text-muted-foreground'>
              Fixed hex ramps, the same in every theme. Hover a swatch for its value.
            </p>
            <PaletteRamps
              tokens={palette}
              values={values}
              theme={(current as ThemeId) || 'classic'}
            />
          </div>
        </div>
      </PageSection>
    </div>
  );
};

const PaletteRamps = ({
  tokens,
  values,
  theme,
}: {
  tokens: ThemeToken[];
  values: Values | null;
  theme: ThemeId;
}): ReactElement => {
  const ramps = new Map<string, ThemeToken[]>();
  for (const t of tokens) {
    const hue = t.name.split('-')[1] ?? '';
    ramps.set(hue, [...(ramps.get(hue) ?? []), t]);
  }
  return (
    <div className='flex flex-col gap-2 overflow-x-auto rounded-lg border border-border p-3'>
      {[...ramps].map(([hue, steps]) => (
        <div key={hue} className='flex items-center gap-2'>
          <span className='w-16 shrink-0 font-mono text-[11px] text-muted-foreground'>{hue}</span>
          <div className='flex gap-1'>
            {steps.map(s => {
              const v = values?.[theme]?.get(s.name)?.color ?? values?.classic.get(s.name)?.color;
              const step = s.name.split('-').pop();
              return (
                <div
                  key={s.name}
                  className='flex w-11 flex-col items-center gap-0.5'
                  title={`--color-${s.name}: ${s.expr}`}
                >
                  <span
                    className='block h-7 w-full rounded-md border border-border'
                    style={v ? { background: css(v) } : undefined}
                  />
                  <span className='font-mono text-[10px] text-muted-foreground'>{step}</span>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
};
