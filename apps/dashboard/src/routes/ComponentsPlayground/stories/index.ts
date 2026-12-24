import type { ComponentStory } from './types';
import { BUTTON_STORY } from './button';
import { TABS_STORY } from './tabs';
import { KBD_STORY } from './kbd';
import { INPUT_STORY } from './input';
import { SELECT_STORY } from './select';
import { POPOVER_STORY } from './popover';
import { TOOLTIP_STORY } from './tooltip';
import { DIALOG_STORY } from './dialog';
import { DRAWER_STORY } from './drawer';
import { TOAST_STORY } from './toast';
import { SKELETON_STORY } from './skeleton';
import { BADGE_STORY } from './badge';
import { TOGGLE_STORY } from './toggle';
import { SWITCH_STORY } from './switch';
import { CHECKBOX_STORY } from './checkbox';
import { RADIO_GROUP_STORY } from './radio-group';
import { TOGGLE_GROUP_STORY } from './toggle-group';
import { AVATAR_STORY } from './avatar';
import { LABEL_STORY } from './label';
import { TEXTAREA_STORY } from './textarea';

/** Every component's review data, keyed by registry id. */
export const STORIES: Readonly<Record<string, ComponentStory>> = Object.fromEntries(
  [
    BUTTON_STORY,
    TABS_STORY,
    KBD_STORY,
    INPUT_STORY,
    SELECT_STORY,
    POPOVER_STORY,
    TOOLTIP_STORY,
    DIALOG_STORY,
    DRAWER_STORY,
    TOAST_STORY,
    SKELETON_STORY,
    BADGE_STORY,
    TOGGLE_STORY,
    SWITCH_STORY,
    CHECKBOX_STORY,
    RADIO_GROUP_STORY,
    TOGGLE_GROUP_STORY,
    AVATAR_STORY,
    LABEL_STORY,
    TEXTAREA_STORY,
  ].map(s => [s.id, s]),
);
