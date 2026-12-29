import { ReactElement } from 'react';
import { TokenUse, TokensTable } from './tokensTable';

/** Color tokens the @xyne/ui Button reads (packages/xyne-ui/src/components/button/index.tsx). */
export const BUTTON_TOKENS: readonly TokenUse[] = [
  { token: 'primary', uses: ['default: fill (80% on hover)', 'link: text'] },
  { token: 'primary-foreground', uses: ['default: text'] },
  {
    token: 'secondary',
    uses: ['secondary: fill', 'secondary: hover fill, mixed 5% toward foreground'],
  },
  { token: 'secondary-foreground', uses: ['secondary: text'] },
  {
    token: 'foreground',
    uses: [
      'outline and ghost: text at rest, on hover and while a menu is open',
      'secondary: hover mix',
    ],
  },
  { token: 'background', uses: ['outline: fill'] },
  {
    token: 'muted',
    uses: ['outline and ghost: hover fill', 'outline and ghost: fill while a menu is open'],
    dormant: 'ghost hover at 50% in .dark hosts only',
  },
  { token: 'border', uses: ['outline: border'] },
  {
    token: 'destructive',
    uses: [
      'destructive: tint at 10% (20% on hover) and text',
      'destructive: focus border and ring',
      'any variant: border and ring when aria-invalid',
    ],
    dormant: 'stronger tints in .dark hosts only',
  },
  { token: 'ring', uses: ['focus ring and border on keyboard focus'] },
  {
    token: 'input',
    uses: [],
    dormant: 'outline border and fill in .dark hosts only',
  },
];

export const ButtonTokens = (): ReactElement => (
  <TokensTable component='Button' tokens={BUTTON_TOKENS} />
);
