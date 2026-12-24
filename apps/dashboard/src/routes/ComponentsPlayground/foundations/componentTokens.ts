import { BADGE_TOKENS } from '../playgrounds/BadgePlayground';
import { CHECKBOX_TOKENS } from '../playgrounds/CheckboxPlayground';
import { BUTTON_TOKENS } from '../playgrounds/buttonTokens';
import { LABEL_TOKENS } from '../playgrounds/LabelPlayground';
import { RADIO_GROUP_TOKENS } from '../playgrounds/RadioGroupPlayground';
import { TOAST_TOKENS } from '../playgrounds/ToastPlayground';
import { TOGGLE_GROUP_TOKENS } from '../playgrounds/ToggleGroupPlayground';
import { INPUT_TOKENS } from '../playgrounds/InputPlayground';
import { TOGGLE_TOKENS } from '../playgrounds/TogglePlayground';
import { SWITCH_TOKENS } from '../playgrounds/SwitchPlayground';
import { KBD_TOKENS } from '../playgrounds/KbdPlayground';
import { SKELETON_TOKENS } from '../playgrounds/SkeletonPlayground';
import { POPOVER_TOKENS } from '../playgrounds/PopoverPlayground';
import { SELECT_TOKENS } from '../playgrounds/SelectPlayground';
import { DIALOG_TOKENS } from '../playgrounds/DialogPlayground';
import { DRAWER_TOKENS } from '../playgrounds/DrawerPlayground';
import { AVATAR_TOKENS } from '../playgrounds/AvatarPlayground';
import { TEXTAREA_TOKENS } from '../playgrounds/TextareaPlayground';
import { TOOLTIP_TOKENS } from '../playgrounds/TooltipPlayground';
import { TABS_TOKENS } from '../playgrounds/tabsTokens';
import type { TokenUse } from '../playgrounds/tokensTable';

/**
 * Which color tokens each @xyne/ui component reads, for the Color tokens page. Each component's
 * playground keeps its own list (shown in its "Color tokens" section); add it here too when a
 * component gets a playground.
 */
export const COMPONENT_TOKENS: readonly { component: string; tokens: readonly TokenUse[] }[] = [
  { component: 'Button', tokens: BUTTON_TOKENS },
  { component: 'Tabs', tokens: TABS_TOKENS },
  { component: 'Badge', tokens: BADGE_TOKENS },
  { component: 'Kbd', tokens: KBD_TOKENS },
  { component: 'Skeleton', tokens: SKELETON_TOKENS },
  { component: 'Checkbox', tokens: CHECKBOX_TOKENS },
  { component: 'Switch', tokens: SWITCH_TOKENS },
  { component: 'Toggle', tokens: TOGGLE_TOKENS },
  { component: 'Input', tokens: INPUT_TOKENS },
  { component: 'ToggleGroup', tokens: TOGGLE_GROUP_TOKENS },
  { component: 'Label', tokens: LABEL_TOKENS },
  { component: 'Toast', tokens: TOAST_TOKENS },
  { component: 'RadioGroup', tokens: RADIO_GROUP_TOKENS },
  { component: 'Tooltip', tokens: TOOLTIP_TOKENS },
  { component: 'Textarea', tokens: TEXTAREA_TOKENS },
  { component: 'Avatar', tokens: AVATAR_TOKENS },
  { component: 'Dialog', tokens: DIALOG_TOKENS },
  { component: 'Drawer', tokens: DRAWER_TOKENS },
  { component: 'Popover', tokens: POPOVER_TOKENS },
  { component: 'Select', tokens: SELECT_TOKENS },
];

export interface ComponentUse {
  component: string;
  uses: string[];
  dormant?: string;
}

/** token name (no dashes) → the component parts that read it */
export const usesByToken = (): Map<string, ComponentUse[]> => {
  const map = new Map<string, ComponentUse[]>();
  for (const { component, tokens } of COMPONENT_TOKENS) {
    for (const { token, uses, dormant } of tokens) {
      const list = map.get(token) ?? [];
      list.push({ component, uses, ...(dormant ? { dormant } : {}) });
      map.set(token, list);
    }
  }
  return map;
};
