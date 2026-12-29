import { ReactElement } from 'react';
import { TokenUse, TokensTable } from './tokensTable';

/** Color tokens the @xyne/ui Tabs reads (packages/xyne-ui/src/components/tabs/tabs.tsx). */
export const TABS_TOKENS: readonly TokenUse[] = [
  { token: 'primary', uses: ['line: active underline bar'] },
  {
    token: 'accent',
    uses: ['default: active tab fill (the sliding indicator, or the tab when not animated)'],
  },
  { token: 'accent-foreground', uses: ['default: active tab text when not animated'] },
  { token: 'muted', uses: ['default: hover fill at 60%', 'enclosed: track fill'] },
  { token: 'background', uses: ['enclosed: active tab fill'] },
  {
    token: 'foreground',
    uses: ['active tab text', 'hover text'],
  },
  {
    token: 'muted-foreground',
    uses: ['inactive tab text', 'list text'],
  },
  { token: 'ring', uses: ['focus ring and outline on keyboard focus'] },
  {
    token: 'input',
    uses: [],
    dormant: 'enclosed active border and fill in .dark hosts only',
  },
];

export const TabsTokens = (): ReactElement => <TokensTable component='Tabs' tokens={TABS_TOKENS} />;
