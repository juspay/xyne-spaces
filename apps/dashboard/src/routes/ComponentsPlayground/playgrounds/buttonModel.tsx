import { ComponentProps, ReactElement, ReactNode } from 'react';
import { Button } from '@xyne/ui/components/button';
import { ArrowRightIcon, PlusIcon } from 'lucide-react';

// Mirrors the cva options in packages/xyne-ui/src/components/button.tsx.
export const VARIANTS = [
  'default',
  'secondary',
  'outline',
  'ghost',
  'destructive',
  'link',
] as const;
export const TEXT_SIZES = ['xs', 'sm', 'default', 'lg', 'xl'] as const;
export const ICON_SIZES = ['icon-xs', 'icon-sm', 'icon', 'icon-lg', 'icon-xl'] as const;
export const SIZES = [...TEXT_SIZES, ...ICON_SIZES] as const;
export const ICONS = ['none', 'start', 'end'] as const;
export const ELEMENTS = ['button', 'a (link)'] as const;

export type Variant = (typeof VARIANTS)[number];
export type Size = (typeof SIZES)[number];
export type IconSlot = (typeof ICONS)[number];
export type RenderAs = (typeof ELEMENTS)[number];

export interface ButtonSettings {
  variant: Variant;
  size: Size;
  label: string;
  icon: IconSlot;
  element: RenderAs;
  disabled: boolean;
  focusableWhenDisabled: boolean;
  invalid: boolean;
  expanded: boolean;
  hasPopup: boolean;
  className: string;
}

export const DEFAULTS: ButtonSettings = {
  variant: 'default',
  size: 'default',
  label: 'Button',
  icon: 'none',
  element: 'button',
  disabled: false,
  focusableWhenDisabled: false,
  invalid: false,
  expanded: false,
  hasPopup: false,
  className: '',
};

export const isIconSize = (size: Size): boolean => size.startsWith('icon');

/** Rendered height of each @xyne/ui size (shadcn base-nova, plus Xyne's xl). */
export const UI_HEIGHT = Object.fromEntries([
  ['xs', 24],
  ['sm', 28],
  ['default', 32],
  ['lg', 36],
  ['xl', 40],
  ['icon-xs', 24],
  ['icon-sm', 28],
  ['icon', 32],
  ['icon-lg', 36],
  ['icon-xl', 40],
]) as Record<Size, number>;

// ---------------------------------------------------------------------------------------------
// The dashboard's own Button (apps/dashboard/src/components/ui/Button), with only what it has.

export const DASH_VARIANTS = [
  'default',
  'secondary',
  'outline',
  'ghost',
  'destructive',
  'link',
] as const;
export const DASH_SIZES = ['sm', 'default', 'lg', 'icon', 'iconSm', 'iconLg', 'inline'] as const;
export type DashVariant = (typeof DASH_VARIANTS)[number];
export type DashSize = (typeof DASH_SIZES)[number];

/** Rendered height of each dashboard size; `inline` has none (sized by its content). */
export const DASH_HEIGHT: Record<DashSize, number | null> = {
  sm: 32,
  default: 36,
  lg: 40,
  icon: 36,
  iconSm: 32,
  iconLg: 40,
  inline: null,
};
export const isDashIconSize = (size: DashSize): boolean =>
  size === 'icon' || size === 'iconSm' || size === 'iconLg';

export interface DashSettings {
  variant: DashVariant;
  size: DashSize;
  label: string;
  icon: IconSlot;
  disabled: boolean;
  /** Built-in spinner; also disables the button. */
  loading: boolean;
  /** Simulates `trackAction`: a 1.5s async action with the pending spinner. */
  trackAction: boolean;
  /** Surfaced as `data-ph-capture-attribute-track-id` for PostHog autocapture. */
  trackId: string;
  invalid: boolean;
  expanded: boolean;
  hasPopup: boolean;
  className: string;
}

export const DASH_DEFAULTS: DashSettings = {
  variant: 'default',
  size: 'default',
  label: 'Button',
  icon: 'none',
  disabled: false,
  loading: false,
  trackAction: false,
  trackId: '',
  invalid: false,
  expanded: false,
  hasPopup: false,
  className: '',
};

/** Label plus optional icon, shared by the package and dashboard previews. */
export const buttonContent = (
  s: Pick<ButtonSettings, 'label' | 'icon'>,
  iconOnly: boolean,
  withDataIcon: boolean,
): ReactNode => {
  const label = s.label || 'Button';
  if (iconOnly) return <PlusIcon />;
  if (s.icon === 'start')
    return (
      <>
        <PlusIcon data-icon={withDataIcon ? 'inline-start' : undefined} />
        {label}
      </>
    );
  if (s.icon === 'end')
    return (
      <>
        {label}
        <ArrowRightIcon data-icon={withDataIcon ? 'inline-end' : undefined} />
      </>
    );
  return label;
};

/** Base UI `render` target for "render as: a (link)". */
const renderAsLink = ({ children, ...props }: ComponentProps<'a'>): ReactElement => (
  <a
    {...props}
    href='#preview'
    data-track-category='ComponentsPlayground'
    data-track-name='Preview link button'
  >
    {children}
  </a>
);

/** The @xyne/ui Button with the playground settings applied. */
export const PlaygroundButton = ({
  s,
  variant = s.variant,
  size = s.size,
}: {
  s: ButtonSettings;
  variant?: Variant;
  size?: Size;
}): ReactElement => {
  const iconOnly = isIconSize(size);
  const asLink = s.element === 'a (link)';
  return (
    <Button
      variant={variant}
      size={size}
      disabled={s.disabled}
      focusableWhenDisabled={s.focusableWhenDisabled}
      aria-invalid={s.invalid || undefined}
      aria-expanded={s.expanded || undefined}
      aria-haspopup={s.hasPopup || undefined}
      aria-label={iconOnly ? s.label || 'Button' : undefined}
      className={s.className || undefined}
      nativeButton={!asLink}
      render={asLink ? renderAsLink : undefined}
    >
      {buttonContent(s, iconOnly, true)}
    </Button>
  );
};

const jsx = (component: string, attrs: string[], children: string): string => {
  const open =
    attrs.length > 2
      ? `<${component}\n  ${attrs.join('\n  ')}\n>`
      : `<${component}${attrs.map(a => ` ${a}`).join('')}>`;
  const body = children.includes('\n') || attrs.length > 2 ? `\n  ${children}\n` : children;
  return `${open}${body}</${component}>`;
};

const childrenCode = (
  s: Pick<ButtonSettings, 'label' | 'icon'>,
  iconOnly: boolean,
  withDataIcon: boolean,
): string => {
  const label = s.label || 'Button';
  if (iconOnly) return '<PlusIcon />';
  const di = (side: string): string => (withDataIcon ? ` data-icon="inline-${side}"` : '');
  if (s.icon === 'start') return `<PlusIcon${di('start')} />\n  ${label}`;
  if (s.icon === 'end') return `${label}\n  <ArrowRightIcon${di('end')} />`;
  return label;
};

export const toCode = (s: ButtonSettings): string => {
  const iconOnly = isIconSize(s.size);
  const attrs: string[] = [];
  if (s.variant !== 'default') attrs.push(`variant="${s.variant}"`);
  if (s.size !== 'default') attrs.push(`size="${s.size}"`);
  if (s.disabled) attrs.push('disabled');
  if (s.disabled && s.focusableWhenDisabled) attrs.push('focusableWhenDisabled');
  if (s.invalid) attrs.push('aria-invalid');
  if (s.expanded) attrs.push('aria-expanded');
  if (s.hasPopup) attrs.push('aria-haspopup');
  if (iconOnly) attrs.push(`aria-label="${s.label || 'Button'}"`);
  if (s.className) attrs.push(`className="${s.className}"`);
  if (s.element === 'a (link)')
    attrs.push('nativeButton={false}', 'render={<a href="/somewhere" />}');
  return `import { Button } from "@xyne/ui/components/button"\n\n${jsx('Button', attrs, childrenCode(s, iconOnly, true))}`;
};

export const toDashCode = (d: DashSettings): string => {
  const iconOnly = isDashIconSize(d.size);
  const attrs: string[] = [];
  if (d.variant !== 'default') attrs.push(`variant="${d.variant}"`);
  if (d.size !== 'default') attrs.push(`size="${d.size}"`);
  if (d.disabled) attrs.push('disabled');
  if (d.loading) attrs.push('loading');
  if (d.trackAction) attrs.push('trackAction={saveChanges}');
  if (d.trackId) attrs.push(`trackId="${d.trackId}"`);
  if (d.invalid) attrs.push('aria-invalid');
  if (d.expanded) attrs.push('aria-expanded');
  if (d.hasPopup) attrs.push('aria-haspopup');
  if (iconOnly) attrs.push(`aria-label="${d.label || 'Button'}"`);
  if (d.className) attrs.push(`className="${d.className}"`);
  return `import { Button } from "@/components/ui/Button"\n\n${jsx('Button', attrs, childrenCode(d, iconOnly, false))}`;
};
