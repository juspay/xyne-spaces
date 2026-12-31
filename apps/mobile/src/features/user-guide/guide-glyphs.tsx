import type { ComponentType, ReactElement } from 'react';

import { ICON_SIZE } from '@/src/design-system';
import { ThreadsIcon } from '@/src/features/bottom-navigation/icons';
import {
  BellRingGlyph,
  BookmarkGlyph,
  CalendarClockGlyph,
  CanvasGlyph,
  CompassGlyph,
  HashGlyph,
  InfoGlyph,
  LifeBuoyGlyph,
  MessageGlyph,
  MicGlyph,
  PencilGlyph,
  PeopleGlyph,
  PersonGlyph,
  PhoneGlyph,
  PhoneIncomingGlyph,
  PointerClickGlyph,
  PulseGlyph,
  QuestionGlyph,
  SearchGlyph,
  SettingsGlyph,
  ShareGlyph,
  SignInGlyph,
  SirenGlyph,
  SmilePlusGlyph,
  SunriseGlyph,
  TapGlyph,
  TicketGlyph,
  UserCheckGlyph,
  type GlyphProps,
} from '@/src/ui/icons';

import { GuideIcon } from './guide-icons';
import type { GuideIconKey } from './types';

/** The Threads tab's two bubbles, at the glyphs' line weight. */
function ThreadsGlyph({ size = ICON_SIZE.md, color = 'currentColor' }: GlyphProps): ReactElement {
  return <ThreadsIcon width={size} height={size} color={color} strokeWidth={1.5} />;
}

/**
 * The redesigned guide's icon for each key a guide or topic heads with. Keys
 * left out (the ones only step text uses) fall back to the classic icon.
 */
const GUIDE_GLYPHS: Partial<Record<GuideIconKey, ComponentType<GlyphProps>>> = {
  Activity: PulseGlyph,
  BellRing: BellRingGlyph,
  Bookmark: BookmarkGlyph,
  CalendarClock: CalendarClockGlyph,
  CircleQuestionMark: QuestionGlyph,
  Compass: CompassGlyph,
  Hand: TapGlyph,
  Hash: HashGlyph,
  Info: InfoGlyph,
  LifeBuoy: LifeBuoyGlyph,
  LogIn: SignInGlyph,
  MessageCircle: MessageGlyph,
  MessagesSquare: ThreadsGlyph,
  Mic: MicGlyph,
  MousePointerClick: PointerClickGlyph,
  PenLine: PencilGlyph,
  Phone: PhoneGlyph,
  PhoneIncoming: PhoneIncomingGlyph,
  Presentation: CanvasGlyph,
  Search: SearchGlyph,
  Settings2: SettingsGlyph,
  Share2: ShareGlyph,
  Siren: SirenGlyph,
  SmilePlus: SmilePlusGlyph,
  StartThread: ThreadsGlyph,
  Sunrise: SunriseGlyph,
  Ticket: TicketGlyph,
  UserCheck: UserCheckGlyph,
  UserRound: PersonGlyph,
  Users: PeopleGlyph,
};

type GuideGlyphProps = { name: GuideIconKey; size: number; color: string };

/** A guide or topic's icon in the redesigned screens. */
export function GuideGlyph({ name, size, color }: GuideGlyphProps): ReactElement {
  const Glyph = GUIDE_GLYPHS[name];
  if (Glyph) return <Glyph size={size} color={color} />;
  return <GuideIcon name={name} size={size} color={color} strokeWidth={1.5} />;
}
