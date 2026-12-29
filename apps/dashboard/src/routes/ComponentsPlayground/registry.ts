import { ComponentType } from 'react';
import { ColorTokensPage } from './foundations/ColorTokensPage';
import { SizesPage } from './foundations/SizesPage';
import { TypographyPage } from './foundations/TypographyPage';
import { PopoverPlayground } from './playgrounds/PopoverPlayground';
import { SelectPlayground } from './playgrounds/SelectPlayground';
import { DialogPlayground } from './playgrounds/DialogPlayground';
import { DrawerPlayground } from './playgrounds/DrawerPlayground';
import { AvatarPlayground } from './playgrounds/AvatarPlayground';
import { BadgePlayground } from './playgrounds/BadgePlayground';
import { ButtonPlayground } from './playgrounds/ButtonPlayground';
import { KbdPlayground } from './playgrounds/KbdPlayground';
import { CheckboxPlayground } from './playgrounds/CheckboxPlayground';
import { LabelPlayground } from './playgrounds/LabelPlayground';
import { RadioGroupPlayground } from './playgrounds/RadioGroupPlayground';
import { SkeletonPlayground } from './playgrounds/SkeletonPlayground';
import { InputPlayground } from './playgrounds/InputPlayground';
import { ToggleGroupPlayground } from './playgrounds/ToggleGroupPlayground';
import { TogglePlayground } from './playgrounds/TogglePlayground';
import { ToastPlayground } from './playgrounds/ToastPlayground';
import { SwitchPlayground } from './playgrounds/SwitchPlayground';
import { TextareaPlayground } from './playgrounds/TextareaPlayground';
import { TooltipPlayground } from './playgrounds/TooltipPlayground';
import { TabsPlayground } from './playgrounds/TabsPlayground';

/** Props every playground receives from the page. */
export interface PlaygroundProps {
  /** "Show dashboard usage" is on: render the dashboard's current version alongside. */
  compare: boolean;
}

/** Sidebar groups, in order. */
export const GROUPS = [
  { id: 'foundations', label: 'Foundations' },
  { id: 'components', label: 'Components' },
] as const;
export type PlaygroundGroup = (typeof GROUPS)[number]['id'];

/**
 * One entry per page. `foundations` pages show what @xyne/ui follows (type, sizes, color tokens);
 * `components` pages hold one @xyne/ui component each. Add a components entry when a component
 * lands in the package, and add its color tokens to foundations/componentTokens.ts.
 */
export interface PlaygroundEntry {
  id: string;
  name: string;
  group: PlaygroundGroup;
  /** Import path in the package, or the file a foundations page reads. */
  source: string;
  description: string;
  /** Where the dashboard's current version lives, shown when comparing. Components only. */
  dashboardSource?: string;
  Playground: ComponentType<PlaygroundProps>;
}

const TYPOGRAPHY: PlaygroundEntry = {
  id: 'typography',
  name: 'Typography',
  group: 'foundations',
  source: 'apps/dashboard/src/global.css (@theme)',
  description:
    'Font families and the type steps @xyne/ui components use, measured from the components as they render here.',
  Playground: TypographyPage,
};

const SIZES: PlaygroundEntry = {
  id: 'sizes',
  name: 'Sizes',
  group: 'foundations',
  source: 'apps/dashboard/src/global.css (--radius, --spacing)',
  description:
    'Control heights shared by Button and Tabs, corner radii, spacing steps and focus rings, measured live.',
  Playground: SizesPage,
};

const COLOR_TOKENS: PlaygroundEntry = {
  id: 'colors',
  name: 'Color tokens',
  group: 'foundations',
  source: '@xyne/ui/contract',
  description:
    'Every color token, resolved in each theme, with contrast for the pairs components draw and the component parts that read each one.',
  Playground: ColorTokensPage,
};

const BUTTON: PlaygroundEntry = {
  id: 'button',
  name: 'Button',
  group: 'components',
  source: '@xyne/ui/components/button',
  dashboardSource: '@/components/ui/Button',
  description:
    '@xyne/ui Button on Base UI: six variants and ten sizes (xs 24 to xl 40, icon-xs to icon-xl).',
  Playground: ButtonPlayground,
};

const TABS: PlaygroundEntry = {
  id: 'tabs',
  name: 'Tabs',
  group: 'components',
  source: '@xyne/ui/components/tabs',
  dashboardSource: '@/components/ui/Tabs',
  description:
    '@xyne/ui Tabs on Base UI: default (soft pill), enclosed and line variants, sizes xs to xl, a sliding indicator, and scrolling when the row overflows.',
  Playground: TabsPlayground,
};

const BADGE: PlaygroundEntry = {
  id: 'badge',
  name: 'Badge',
  group: 'components',
  source: '@xyne/ui/components/badge',
  dashboardSource: 'the old ui/Badge (deleted, copied here)',
  description:
    '@xyne/ui Badge on Base UI: eight variants (default, secondary, destructive, outline, ghost, link and the success and info tints), 20px tall, with a render prop.',
  Playground: BadgePlayground,
};

const KBD: PlaygroundEntry = {
  id: 'kbd',
  name: 'Kbd',
  group: 'components',
  source: '@xyne/ui/components/kbd',
  dashboardSource: '@/components/ui/ShortcutHint',
  description:
    '@xyne/ui Kbd: default, a 20px bordered key cap that restyles inside tooltips, and ghost, which takes the surrounding text colour at 60%.',
  Playground: KbdPlayground,
};

const SKELETON: PlaygroundEntry = {
  id: 'skeleton',
  name: 'Skeleton',
  group: 'components',
  source: '@xyne/ui/components/skeleton',
  description:
    '@xyne/ui Skeleton: a pulsing muted block that keeps the corner radius a call site sets and holds still under reduced motion.',
  Playground: SkeletonPlayground,
};

const CHECKBOX: PlaygroundEntry = {
  id: 'checkbox',
  name: 'Checkbox',
  group: 'components',
  source: '@xyne/ui/components/checkbox',
  dashboardSource: '@/components/ui/Checkbox',
  description:
    '@xyne/ui Checkbox on Base UI: a 16px box, transparent when off and primary when on, with checked, mixed and disabled states.',
  Playground: CheckboxPlayground,
};

const TOGGLE: PlaygroundEntry = {
  id: 'toggle',
  name: 'Toggle',
  group: 'components',
  source: '@xyne/ui/components/toggle',
  dashboardSource: '@/components/ui/Toggle',
  description:
    '@xyne/ui Toggle on Base UI: default and outline, on the Button size scale (xs 24 to xl 40, icon-xs to icon-xl). Muted at rest; ink when pressed or hovered.',
  Playground: TogglePlayground,
};

const TOGGLE_GROUP: PlaygroundEntry = {
  id: 'toggle-group',
  name: 'ToggleGroup',
  group: 'components',
  source: '@xyne/ui/components/toggle-group',
  dashboardSource: 'SegmentedToggle, Tabs and hand-built groups (9 looks)',
  description:
    '@xyne/ui ToggleGroup on Base UI: a row of Toggle items with variant, size, spacing and single or multiple selection.',
  Playground: ToggleGroupPlayground,
};

const INPUT: PlaygroundEntry = {
  id: 'input',
  name: 'Input',
  group: 'components',
  source: '@xyne/ui/components/input',
  dashboardSource: '@/components/ui/Input',
  description:
    '@xyne/ui Input on Base UI: sizes xs 24 to xl 40, 8px corners, a 2px focus ring, a red invalid ring, and a show/hide button on password fields.',
  Playground: InputPlayground,
};

const SWITCH: PlaygroundEntry = {
  id: 'switch',
  name: 'Switch',
  group: 'components',
  source: '@xyne/ui/components/switch',
  dashboardSource: '@/components/ui/Switch',
  description:
    '@xyne/ui Switch on Base UI: 32×18.4 (sm 24×14), primary when on, the input colour when off.',
  Playground: SwitchPlayground,
};

const LABEL: PlaygroundEntry = {
  id: 'label',
  name: 'Label',
  group: 'components',
  source: '@xyne/ui/components/label',
  description:
    '@xyne/ui Label: 14px medium text with no colour of its own, dimmed by a disabled group or peer.',
  Playground: LabelPlayground,
};

const TOAST: PlaygroundEntry = {
  id: 'toast',
  name: 'Toast',
  group: 'components',
  source: '@xyne/ui/components/toast',
  dashboardSource: 'AppToaster (components/AppShell/AppToaster.tsx)',
  description:
    '@xyne/ui toast on Base UI: a toast manager, a Toaster and its parts. The dashboard calls it through toast from @/utils/toast and draws it with AppToaster, top-right.',
  Playground: ToastPlayground,
};

const RADIO_GROUP: PlaygroundEntry = {
  id: 'radio-group',
  name: 'RadioGroup',
  group: 'components',
  source: '@xyne/ui/components/radio-group',
  dashboardSource: '@/components/ui/RadioGroup',
  description:
    '@xyne/ui RadioGroup on Base UI: 16px items with a primary disc and a white dot when checked.',
  Playground: RadioGroupPlayground,
};

const TOOLTIP: PlaygroundEntry = {
  id: 'tooltip',
  name: 'Tooltip',
  group: 'components',
  source: '@xyne/ui/components/tooltip',
  dashboardSource: '@/components/ui/Tooltip',
  description:
    '@xyne/ui Tooltip on Base UI: a foreground bubble with an arrow, 4px from its trigger, capped at 320px wide.',
  Playground: TooltipPlayground,
};

const TEXTAREA: PlaygroundEntry = {
  id: 'textarea',
  name: 'Textarea',
  group: 'components',
  source: '@xyne/ui/components/textarea',
  dashboardSource: '@/components/ui/Textarea',
  description:
    '@xyne/ui Textarea: grows with its content (field-sizing-content) from a 64px minimum, with rounded-lg corners.',
  Playground: TextareaPlayground,
};

const AVATAR: PlaygroundEntry = {
  id: 'avatar',
  name: 'Avatar',
  group: 'components',
  source: '@xyne/ui/components/avatar',
  dashboardSource: '@/components/ui/Avatar',
  description:
    '@xyne/ui Avatar on Base UI: round, 24 / 32 / 40px, a muted fallback, a 1px inner ring, AvatarBadge and AvatarGroup.',
  Playground: AvatarPlayground,
};

const DIALOG: PlaygroundEntry = {
  id: 'dialog',
  name: 'Dialog',
  group: 'components',
  source: '@xyne/ui/components/dialog',
  dashboardSource: '@/components/ui/Dialog',
  description:
    '@xyne/ui Dialog on Base UI: a centred panel with 12px corners, 16px padding, a close X, a tinted footer band and a black/10 scrim, 384px wide. Opens for real, with an alertdialog role.',
  Playground: DialogPlayground,
};

const DRAWER: PlaygroundEntry = {
  id: 'drawer',
  name: 'Drawer',
  group: 'components',
  source: '@xyne/ui/components/drawer',
  dashboardSource: '@/components/ui/Drawer',
  description:
    '@xyne/ui Drawer on Base UI: slides in from any edge, with a swipe handle, snap points and nested stacking.',
  Playground: DrawerPlayground,
};

const POPOVER: PlaygroundEntry = {
  id: 'popover',
  name: 'Popover',
  group: 'components',
  source: '@xyne/ui/components/popover',
  dashboardSource: '@/components/ui/Popover',
  description:
    '@xyne/ui Popover on Base UI: a content-sized card with 6px corners, a 1px border, 16px padding and a shadow, 4px from its trigger.',
  Playground: PopoverPlayground,
};

const SELECT: PlaygroundEntry = {
  id: 'select',
  name: 'Select',
  group: 'components',
  source: '@xyne/ui/components/select',
  dashboardSource: '@/components/ui/Select',
  description:
    '@xyne/ui Select on Base UI: trigger sizes sm 28, default 32, lg 36 and xl 40; a bordered list with 6px corners, 28px rows and a 300px cap with scroll arrows.',
  Playground: SelectPlayground,
};

export const PLAYGROUNDS: PlaygroundEntry[] = [
  TYPOGRAPHY,
  SIZES,
  COLOR_TOKENS,
  BUTTON,
  TABS,
  BADGE,
  KBD,
  SKELETON,
  CHECKBOX,
  SWITCH,
  TOGGLE,
  TOGGLE_GROUP,
  INPUT,
  LABEL,
  TOAST,
  RADIO_GROUP,
  TOOLTIP,
  TEXTAREA,
  AVATAR,
  DIALOG,
  DRAWER,
  POPOVER,
  SELECT,
];
export const DEFAULT_PLAYGROUND = BUTTON;
