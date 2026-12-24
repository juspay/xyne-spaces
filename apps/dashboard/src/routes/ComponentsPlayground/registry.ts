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
    'shadcn base-nova Button on Base UI. Six variants, ten sizes (xs to xl, icon-xs to icon-xl).',
  Playground: ButtonPlayground,
};

const TABS: PlaygroundEntry = {
  id: 'tabs',
  name: 'Tabs',
  group: 'components',
  source: '@xyne/ui/components/tabs',
  dashboardSource: '@/components/ui/Tabs',
  description:
    'shadcn base-nova Tabs on Base UI. Variants default (soft pill), enclosed and line; sizes xs to xl; sliding motion; scrolls when it overflows.',
  Playground: TabsPlayground,
};

const BADGE: PlaygroundEntry = {
  id: 'badge',
  name: 'Badge',
  group: 'components',
  source: '@xyne/ui/components/badge',
  dashboardSource: 'the old ui/Badge (deleted, copied here)',
  description:
    '@xyne/ui Badge on Base UI: eight variants (default, secondary, destructive, outline, ghost, link and the success and info tints), 20px, render prop. The 43 former ui/Badge call sites and the open decisions are under Dashboard usage.',
  Playground: BadgePlayground,
};

const KBD: PlaygroundEntry = {
  id: 'kbd',
  name: 'Kbd',
  group: 'components',
  source: '@xyne/ui/components/kbd',
  dashboardSource: '@/components/ui/ShortcutHint',
  description:
    '@xyne/ui Kbd with two variants (landed 15 Dec): default, a 20px bordered chip that restyles inside tooltips, and ghost, which inherits the text around it at 60%. The 19 looks of today’s 56 sites and the variant each moves to are under Dashboard usage.',
  Playground: KbdPlayground,
};

const SKELETON: PlaygroundEntry = {
  id: 'skeleton',
  name: 'Skeleton',
  group: 'components',
  source: '@xyne/ui/components/skeleton',
  description:
    '@xyne/ui Skeleton: a pulsing muted block that keeps the radius a call site sets and holds still under reduced motion. The dashboard wrapper was removed (17 Dec): every placeholder imports this one default look. Before and now for every look, and the decisions, are under Dashboard usage.',
  Playground: SkeletonPlayground,
};

const CHECKBOX: PlaygroundEntry = {
  id: 'checkbox',
  name: 'Checkbox',
  group: 'components',
  source: '@xyne/ui/components/checkbox',
  dashboardSource: '@/components/ui/Checkbox',
  description:
    'Stock shadcn base-nova Checkbox on Base UI: a 16px box, transparent off and primary on. Plan stage: today’s 8 looks, the planned mixed and disabled edits and the open size and colour decisions are under Dashboard usage.',
  Playground: CheckboxPlayground,
};

const TOGGLE: PlaygroundEntry = {
  id: 'toggle',
  name: 'Toggle',
  group: 'components',
  source: '@xyne/ui/components/toggle',
  dashboardSource: '77 hand-rolled toggles (editor toolbar, filters, media)',
  description:
    'shadcn base-nova Toggle on Base UI: default and outline, with the package Button’s sizes (xs 24 to xl 40, icon-xs 24 to icon-xl 40). Muted at rest, ink when pressed or hovered. Migrating: the dashboard uses it through the logic-only ui/Toggle; rulings are under Dashboard usage.',
  Playground: TogglePlayground,
};

const TOGGLE_GROUP: PlaygroundEntry = {
  id: 'toggle-group',
  name: 'ToggleGroup',
  group: 'components',
  source: '@xyne/ui/components/toggle-group',
  dashboardSource: 'SegmentedToggle, Tabs and hand-built groups (9 looks)',
  description:
    'Stock shadcn base-nova ToggleGroup on Base UI: Toggle items with variant, size, spacing and multiple. Plan stage: the 9 looks the dashboard draws today, and the proposed enclosed and default variants, are under Dashboard usage.',
  Playground: ToggleGroupPlayground,
};

const INPUT: PlaygroundEntry = {
  id: 'input',
  name: 'Input',
  group: 'components',
  source: '@xyne/ui/components/input',
  dashboardSource: '@/components/ui/Input',
  description:
    '@xyne/ui Input on Base UI: sizes xs 24 to xl 40, 8px corners, a quiet 2px focus ring, a red invalid ring, and a show/hide button on every password field. No flat look (O3). Beside the real ui/Input pass-through; the looks, sizes, password and state tabs are under Dashboard usage.',
  Playground: InputPlayground,
};

const SWITCH: PlaygroundEntry = {
  id: 'switch',
  name: 'Switch',
  group: 'components',
  source: '@xyne/ui/components/switch',
  dashboardSource: '@/components/ui/Switch',
  description:
    'Stock shadcn base-nova Switch on Base UI: 32×18.4 (sm 24×14), primary on, input off. Plan stage: today’s 9 switch looks, which become Checkbox or Toggle, and the open size and colour decisions are under Dashboard usage.',
  Playground: SwitchPlayground,
};

const LABEL: PlaygroundEntry = {
  id: 'label',
  name: 'Label',
  group: 'components',
  source: '@xyne/ui/components/label',
  description:
    'Stock shadcn base-nova Label: 14px/500 with leading-none and no colour, dimmed by a disabled group or peer. Plan stage: today’s label looks across 480 sites and the proposed ui/Label wrapper are under Dashboard usage.',
  Playground: LabelPlayground,
};

const TOAST: PlaygroundEntry = {
  id: 'toast',
  name: 'Toast',
  group: 'components',
  source: '@xyne/ui/components/toast',
  dashboardSource: 'AppToaster (components/AppShell/AppToaster.tsx)',
  description:
    '@xyne/ui toast on Base UI (replaces Sonner): a toast manager, a Toaster and parts. The dashboard calls it through toast from @/utils/toast and draws it with AppToaster, top-right. The call shapes fire in both the stock Toaster and AppToaster under Dashboard usage.',
  Playground: ToastPlayground,
};

const RADIO_GROUP: PlaygroundEntry = {
  id: 'radio-group',
  name: 'RadioGroup',
  group: 'components',
  source: '@xyne/ui/components/radio-group',
  dashboardSource: '@/components/ui/RadioGroup',
  description:
    'Stock shadcn base-nova RadioGroup on Base UI: 16px items, primary disc with a white dot when checked. Plan stage: today’s radio lists, option cards, segmented rows and swatches, and the open checked-colour decisions are under Dashboard usage.',
  Playground: RadioGroupPlayground,
};

const TOOLTIP: PlaygroundEntry = {
  id: 'tooltip',
  name: 'Tooltip',
  group: 'components',
  source: '@xyne/ui/components/tooltip',
  dashboardSource: '@/components/ui/Tooltip',
  description:
    'Stock shadcn base-nova Tooltip on Base UI: a foreground popup with an arrow, 4px from the trigger, capped at 320px. Plan stage: the ten looks of today’s 416 sites, live on hover, and the open decisions are under Dashboard usage.',
  Playground: TooltipPlayground,
};

const TEXTAREA: PlaygroundEntry = {
  id: 'textarea',
  name: 'Textarea',
  group: 'components',
  source: '@xyne/ui/components/textarea',
  dashboardSource: '@/components/ui/Textarea',
  description:
    'Stock shadcn base-nova Textarea: grows with its content (field-sizing-content), 64px minimum, rounded-lg. Plan stage: the four looks of today’s 109 sites and the open sizing, resize and ghost decisions are under Dashboard usage.',
  Playground: TextareaPlayground,
};

const AVATAR: PlaygroundEntry = {
  id: 'avatar',
  name: 'Avatar',
  group: 'components',
  source: '@xyne/ui/components/avatar',
  dashboardSource: '@/components/ui/Avatar',
  description:
    'Stock shadcn base-nova Avatar on Base UI: round, 24 / 32 / 40px, muted fallback, a 1px inner ring, AvatarBadge and AvatarGroup. Plan stage: today’s six looks (square chips on a user palette, presence dots, stacks) and the open shape, size, presence and palette decisions are under Dashboard usage.',
  Playground: AvatarPlayground,
};

const DIALOG: PlaygroundEntry = {
  id: 'dialog',
  name: 'Dialog',
  group: 'components',
  source: '@xyne/ui/components/dialog',
  dashboardSource: '@/components/ui/Dialog',
  description:
    'Stock shadcn base-nova Dialog on Base UI: a centred popover panel, 12px corners, 16px padding, an X, a tinted footer band, a black/10 scrim, 384px wide. Open it for real, switch role to alertdialog, and see today’s Radix dialog beside it. The plan’s nine overlay rulings are under Dashboard usage; the dashboard wrapper has not landed.',
  Playground: DialogPlayground,
};

const DRAWER: PlaygroundEntry = {
  id: 'drawer',
  name: 'Drawer',
  group: 'components',
  source: '@xyne/ui/components/drawer',
  dashboardSource: '@/components/ui/Drawer',
  description:
    'Stock shadcn base-nova Drawer on Base UI: swipes in from any edge, with a swipe handle, snap points and a nested stack. Bottom sheet, 7 modal side sheets (swipeDirection right) and a 390px phone are drawn against today’s vaul sheet under Dashboard usage; the dashboard wrappers have not landed.',
  Playground: DrawerPlayground,
};

const POPOVER: PlaygroundEntry = {
  id: 'popover',
  name: 'Popover',
  group: 'components',
  source: '@xyne/ui/components/popover',
  dashboardSource: '@/components/ui/Popover',
  description:
    '@xyne/ui Popover on Base UI: a content-sized card with 6px corners, a 1px border, 16px padding, shadow and no ring, 4px from the trigger. The temporary positionerClassName lifts it for hosts above z-50. Pinned open beside the real ui/Popover wrapper.',
  Playground: PopoverPlayground,
};

const SELECT: PlaygroundEntry = {
  id: 'select',
  name: 'Select',
  group: 'components',
  source: '@xyne/ui/components/select',
  dashboardSource: '@/components/ui/Select',
  description:
    '@xyne/ui Select on Base UI: trigger sizes sm 28, default 32, lg 36 and xl 40; a list with a border and 6px corners, p-1, 28px rows and a 300px cap with scroll arrows. It opens below the trigger. Beside the real ui/Select wrapper (trigger defaults to lg).',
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
