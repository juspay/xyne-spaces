import { ReactElement, useEffect, useState } from 'react';
import { cn } from '@/utils/classNames';

/**
 * Shared "color tokens this component reads" table for any playground page. Pass the tokens and
 * what the component uses each for; values come from the dashboard's own theme rules. The
 * dashboard declares --color-* with `@theme inline reference`, so they never reach the page; the
 * raw per-theme values (`--muted: 240 4.8% 95.9%`) do, in [data-theme="…"] rules.
 */

export const THEMES = [
  { id: 'classic', label: 'Classic' },
  { id: 'summer_breeze', label: 'Summer Breeze' },
  { id: 'midnight', label: 'Midnight' },
] as const;

export interface TokenUse {
  token: string;
  uses: string[];
  dormant?: string;
}

type ThemeValues = Record<string, Record<string, string>>;

const readThemeValues = (tokens: readonly TokenUse[]): ThemeValues => {
  const out: ThemeValues = {};
  const walk = (rules: CSSRuleList): void => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        const theme = THEMES.find(t => rule.selectorText.trim() === `[data-theme="${t.id}"]`);
        if (theme) {
          for (const { token } of tokens) {
            const v = rule.style.getPropertyValue(`--${token}`).trim();
            if (v) (out[theme.id] ??= {})[token] = v;
          }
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
      // cross-origin sheet: no tokens there
    }
  }
  return out;
};

/** Bare HSL numbers (the dashboard's format) become hsl(); anything else is used as is. */
const toColor = (v: string): string => (/^[\d.]+\s+[\d.]+%\s+[\d.]+%/.test(v) ? `hsl(${v})` : v);

export const useCurrentTheme = (): string => {
  const [theme, setTheme] = useState(() => document.documentElement.dataset['theme'] ?? '');
  useEffect(() => {
    const obs = new MutationObserver(() =>
      setTheme(document.documentElement.dataset['theme'] ?? ''),
    );
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return (): void => obs.disconnect();
  }, []);
  return theme;
};

export const TokensTable = ({
  component,
  tokens,
}: {
  /** Component name for the heading and column, e.g. "Tabs". */
  component: string;
  tokens: readonly TokenUse[];
}): ReactElement => {
  const [values, setValues] = useState<ThemeValues>({});
  const current = useCurrentTheme();
  useEffect(() => setValues(readThemeValues(tokens)), [tokens]);

  return (
    <section className='flex flex-col gap-3'>
      <div>
        <h2 className='text-sm font-semibold text-foreground'>Color tokens {component} reads</h2>
        <p className='text-xs text-muted-foreground'>
          Values are the dashboard&apos;s own, read from its theme rules. The column for the current
          theme is outlined. &ldquo;Dormant&rdquo; uses only apply in hosts that set{' '}
          <code>.dark</code>, which the dashboard never does.
        </p>
      </div>
      <div className='overflow-x-auto rounded-lg border border-border'>
        <table className='w-full border-collapse text-xs'>
          <thead>
            <tr className='bg-muted/50 text-muted-foreground'>
              <th className='px-3 py-2 text-left font-medium'>Token</th>
              <th className='px-3 py-2 text-left font-medium'>Where {component} uses it</th>
              {THEMES.map(t => (
                <th
                  key={t.id}
                  className={cn(
                    'px-3 py-2 text-left font-medium',
                    current === t.id && 'text-foreground',
                  )}
                >
                  {t.label}
                  {current === t.id && ' · current'}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tokens.map(({ token, uses, dormant }) => (
              <tr key={token} className='border-t border-border align-top'>
                <th
                  scope='row'
                  className='px-3 py-2.5 text-left font-mono font-medium text-foreground'
                >
                  --{token}
                </th>
                <td className='px-3 py-2.5 text-muted-foreground'>
                  {uses.map(u => (
                    <div key={u}>{u}</div>
                  ))}
                  {dormant && <div className='italic'>Dormant: {dormant}</div>}
                </td>
                {THEMES.map(t => {
                  const v = values[t.id]?.[token];
                  return (
                    <td
                      key={t.id}
                      className={cn(
                        'px-3 py-2.5 whitespace-nowrap',
                        current === t.id &&
                          'bg-primary/5 outline-1 -outline-offset-1 outline-primary/30',
                      )}
                    >
                      {v ? (
                        <span className='inline-flex items-center gap-2 font-mono text-[11px] text-foreground'>
                          <span
                            className='inline-block size-4 shrink-0 rounded-sm border border-border'
                            style={{ background: toColor(v) }}
                          />
                          {v}
                        </span>
                      ) : (
                        <span className='text-muted-foreground'>not set</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};
