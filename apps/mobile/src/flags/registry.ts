/**
 * Every feature flag in the app.
 *
 * Each flag is a boolean with a removal date. `__tests__/flags.test.ts` fails
 * the build once `removeBy` passes, because good intentions do not delete flags
 * and a red build does. `git blame` says who to ask.
 */

/** A date the expiry test can compare. */
type IsoDate = `${number}-${number}-${number}`;

export type FlagDefinition = {
  /** Switch label on the Beta screen. */
  readonly label: string;
  /** Subtitle under the switch. Say what turning it on does. */
  readonly description: string;
  readonly default: boolean;
  readonly removeBy: IsoDate;
  /**
   * Parent flag. This one is forced off while the parent is off, whatever
   * storage holds. Checked against the registry in the flags test.
   */
  readonly requires?: string;
  /**
   * Changing it changes the route tree, so applying it remounts the protected
   * shell. Everything else is read where it renders and swaps in place.
   */
  readonly remountsShell?: true;
  /**
   * Not offered: no switch on the Beta screen, and always its default, whatever
   * an earlier build stored. Otherwise that value could never be turned off.
   */
  readonly hidden?: true;
};

export const FLAGS = {
  'ui.shell': {
    label: 'New design',
    description: 'The redesigned app. Turn this off to go back to the old design.',
    default: true,
    removeBy: '2026-12-31',
    // Picks the (tabs) or (spaces) navigator.
    remountsShell: true,
  },
  'chat.v3': {
    label: 'Chat v3',
    description: 'The rewritten chat screens. Leave and reopen a conversation after changing this.',
    default: false,
    removeBy: '2026-12-31',
    // Not ready to try.
    hidden: true,
  },
  'ui.dms': {
    label: 'New DMs screen',
    description: 'The redesigned conversation list, in place of the classic one.',
    default: true,
    removeBy: '2026-12-31',
    // The new screen has no in-header search field; search lives in the new
    // bottom bar. Inside the classic shell there is no such bar, so search
    // would be unreachable.
    requires: 'ui.shell',
  },
  'ui.channels': {
    label: 'New Channels screen',
    description: 'The redesigned channel list with sections, in place of the classic one.',
    default: true,
    removeBy: '2026-12-31',
    // Same reason as the DMs screen: search lives in the new bottom bar.
    requires: 'ui.shell',
  },
  'ui.activity': {
    label: 'New Activity screen',
    description: 'The redesigned activity feed, in place of the classic one.',
    default: true,
    removeBy: '2026-12-31',
    // Same reason as the DMs screen: search lives in the new bottom bar.
    requires: 'ui.shell',
  },
  'ui.bookmarks': {
    label: 'New Bookmarks screen',
    description:
      'Saved messages, reminders and completed ones in three tabs, in place of the classic list.',
    default: true,
    removeBy: '2027-03-31',
    // Same reason as the DMs screen: search lives in the new bottom bar.
    requires: 'ui.shell',
  },
  'ui.calls': {
    label: 'New Calls screen',
    description: 'The redesigned Calls tab, with full screens to start, schedule and join calls.',
    default: true,
    removeBy: '2027-03-31',
    // Same reason as the DMs screen: search lives in the new bottom bar.
    requires: 'ui.shell',
  },
  'ui.threads': {
    label: 'New Threads screen',
    description:
      'Threads as cards with their first message and newest replies, what is new since you last read set apart.',
    default: true,
    removeBy: '2027-03-31',
    // Same reason as the DMs screen: search lives in the new bottom bar.
    requires: 'ui.shell',
  },
  'ui.draftsSent': {
    label: 'New Drafts & Sent screen',
    description:
      'Drafts with Twin suggestions, scheduled and sent messages in three tabs, in place of the classic list.',
    default: true,
    removeBy: '2027-03-31',
    // Same reason as the DMs screen: search lives in the new bottom bar.
    requires: 'ui.shell',
  },
  'ui.recordings': {
    label: 'New Recordings screen',
    description:
      'Recordings by day in All, Personal and In threads tabs, recording from the list, and a detail screen whose transcript follows playback.',
    default: true,
    removeBy: '2027-03-31',
    requires: 'ui.shell',
  },
  'ui.createChannel': {
    label: 'New channel creation',
    description:
      'Create a channel on full screens, picking people first, in place of the bottom sheet.',
    default: true,
    removeBy: '2027-03-31',
    requires: 'ui.shell',
  },
  'ui.newMessage': {
    label: 'New message screens',
    description: 'Start a DM or a group on full screens, in place of the bottom sheet.',
    default: true,
    removeBy: '2027-03-31',
    requires: 'ui.shell',
  },
  'ui.conversation': {
    label: 'New conversation screen',
    description: 'The redesigned channel and thread screens, in place of the classic ones.',
    default: true,
    removeBy: '2026-12-31',
    // The new room header has no in-chat search field of its own yet; it
    // ships with the new shell like the other redesigned screens.
    requires: 'ui.shell',
    // Mounts the parked-thread bubbles, which the shell reads once per mount.
    remountsShell: true,
  },
  'ui.search': {
    label: 'New search',
    description: 'The redesigned search screen, in place of the classic one.',
    default: true,
    removeBy: '2027-03-31',
    requires: 'ui.shell',
  },
  'search.nativeRank': {
    label: 'Search: native ranking',
    description:
      'Ranks message search by text alone (default_native), for a backend whose search has no personalized ranking, such as a local one.',
    default: false,
    removeBy: '2027-03-31',
    requires: 'ui.search',
  },
} as const satisfies Record<string, FlagDefinition>;

export type FlagKey = keyof typeof FLAGS;

export type ResolvedFlags = Readonly<Record<FlagKey, boolean>>;

export const FLAG_KEYS = Object.keys(FLAGS) as readonly FlagKey[];

export function isFlagKey(value: string): value is FlagKey {
  return Object.prototype.hasOwnProperty.call(FLAGS, value);
}

/**
 * The flag this one depends on, or `undefined`.
 *
 * `as const satisfies` keeps the literal shape, so `requires` is simply absent
 * from flags that do not declare it and cannot be read off the union directly.
 * Widening once here keeps that cast out of every call site, and narrows the
 * result to a real key on the way out.
 */
export function parentFlag(key: FlagKey): FlagKey | undefined {
  const parent = (FLAGS[key] as FlagDefinition).requires;
  return parent !== undefined && isFlagKey(parent) ? parent : undefined;
}

/** Whether this flag is not offered, so it stays at its default. */
export function isHiddenFlag(key: FlagKey): boolean {
  return (FLAGS[key] as FlagDefinition).hidden === true;
}

/** Whether applying a change to this flag remounts the protected shell. */
export function remountsShell(key: FlagKey): boolean {
  return (FLAGS[key] as FlagDefinition).remountsShell === true;
}
