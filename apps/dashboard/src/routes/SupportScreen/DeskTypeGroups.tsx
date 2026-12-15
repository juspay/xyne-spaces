import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { Accordion } from 'radix-ui';
import {
  ChatChatting,
  ChevronRight,
  EnvelopeDefault,
  Iphone,
  PhoneDefault,
  Share01,
  Slack,
} from '@xyne/icons';
import { ChannelType } from '@xyne/shared';
import { Badge } from '../../components/ui/Badge/Badge';
import { usePlatform } from '../../hooks/usePlatform';
import { cn } from '../../utils/classNames';

type DeskKind = 'app' | 'call' | 'channels' | 'mailbox' | 'slack' | 'social';

export interface DeskTypeGroup {
  kind: DeskKind;
  /** The group's name, which is also the badge its desks wear in the sidebar. */
  label: string;
  /** That badge's colours, on the group's header and on a desk's row outside a group. */
  badgeClassName: string;
  /** The icon the create-desk form shows for this type, in the sidebar's icon set. */
  icon: typeof Iphone;
  /**
   * The icon's colour on the group's header: the badge's own text colour, and a lighter
   * shade on the midnight theme, where the icon sits on the dark sidebar, not on a pale
   * pill. `dark:` would not do: midnight is a `data-theme`, not the `.dark` class.
   */
  iconClassName: string;
}

const MAILBOX: DeskTypeGroup = {
  kind: 'mailbox',
  label: 'Mailbox',
  badgeClassName: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-200',
  icon: EnvelopeDefault,
  iconClassName: 'text-blue-700 [[data-theme=midnight]_&]:text-blue-400',
};

/** In the order the sidebar lists them: by name. */
const GROUPS: readonly DeskTypeGroup[] = [
  {
    kind: 'app',
    label: 'App',
    badgeClassName: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200',
    icon: Iphone,
    iconClassName: 'text-emerald-700 [[data-theme=midnight]_&]:text-emerald-400',
  },
  {
    kind: 'call',
    label: 'Call',
    badgeClassName: 'bg-lime-100 text-lime-700 dark:bg-lime-500/20 dark:text-lime-200',
    icon: PhoneDefault,
    iconClassName: 'text-lime-700 [[data-theme=midnight]_&]:text-lime-400',
  },
  {
    kind: 'channels',
    label: 'Channels',
    badgeClassName: 'bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-200',
    icon: ChatChatting,
    iconClassName: 'text-sky-700 [[data-theme=midnight]_&]:text-sky-400',
  },
  MAILBOX,
  {
    kind: 'slack',
    label: 'Slack',
    badgeClassName: 'bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-500/20 dark:text-fuchsia-200',
    icon: Slack,
    iconClassName: 'text-fuchsia-700 [[data-theme=midnight]_&]:text-fuchsia-400',
  },
  {
    kind: 'social',
    label: 'Social',
    badgeClassName: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-200',
    icon: Share01,
    iconClassName: 'text-amber-700 [[data-theme=midnight]_&]:text-amber-400',
  },
];
const KINDS = GROUPS.map(group => group.kind);

const KIND_BY_TYPE: ReadonlyMap<string, DeskKind> = new Map([
  [ChannelType.APP, 'app'],
  [ChannelType.CALL, 'call'],
  [ChannelType.CHANNELS, 'channels'],
  [ChannelType.SLACK, 'slack'],
  [ChannelType.SOCIAL_MEDIA, 'social'],
]);

/** The group a desk of this type goes in. Any type not listed is a mailbox. */
export const deskTypeGroupOf = (type: string | null | undefined): DeskTypeGroup => {
  const kind = type ? KIND_BY_TYPE.get(type) : undefined;
  return GROUPS.find(group => group.kind === kind) ?? MAILBOX;
};

/** The pill a group's header and its desks' rows share, before the group's colours. */
export const DESK_TYPE_BADGE_CLASS =
  'shrink-0 border-transparent px-1.5 py-0 text-[10px] font-medium leading-tight';

/** Which of the sidebar's lists a set of groups belongs to. */
export type DeskGroupScope = 'joined' | 'notJoined';

/** Joined desks are the ones worked in, so their groups start open; the rest start closed. */
const openByDefault = (scope: DeskGroupScope): boolean => scope === 'joined';

const storageKey = (scope: DeskGroupScope): string => `xyne:desk-sidebar-groups:${scope}`;

/**
 * The groups the user has opened or closed against their scope's default, saved per
 * browser. Saving the exceptions rather than the open list means a type that gets its
 * first desk later still starts the way its scope does.
 */
const readToggled = (scope: DeskGroupScope): ReadonlySet<DeskKind> => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey(scope)) ?? '[]');
    return new Set(Array.isArray(saved) ? KINDS.filter(kind => saved.includes(kind)) : []);
  } catch {
    return new Set();
  }
};

/** The open groups of one scope, as Radix's accordion takes them, kept in sync with storage. */
const useOpenGroups = (scope: DeskGroupScope): [DeskKind[], (next: string[]) => void] => {
  const [toggled, setToggled] = useState(() => readToggled(scope));
  const open = useMemo(
    () => KINDS.filter(kind => toggled.has(kind) !== openByDefault(scope)),
    [toggled, scope],
  );
  const setOpen = useCallback(
    (next: string[]): void => {
      const nextToggled = new Set(toggled);
      // Flip what the click changed, and nothing else.
      for (const kind of KINDS) {
        if (next.includes(kind) !== open.includes(kind)) {
          if (nextToggled.has(kind)) {
            nextToggled.delete(kind);
          } else {
            nextToggled.add(kind);
          }
        }
      }
      setToggled(nextToggled);
      try {
        localStorage.setItem(storageKey(scope), JSON.stringify([...nextToggled]));
      } catch {
        /* ignore quota / private mode */
      }
    },
    [open, scope, toggled],
  );
  return [open, setOpen];
};

interface DeskTypeGroupsProps<T extends { id: string; type: string | null | undefined }> {
  scope: DeskGroupScope;
  /** The scope's desks, in the order each group lists them. */
  desks: readonly T[];
  /** The desk being viewed. A closed group still shows it, so it never drops out of sight. */
  activeDeskId: string | null;
  /** Whether a desk has news. A closed group counts its desks that do. */
  isUnread: (desk: T) => boolean;
  renderDesk: (desk: T, group: DeskTypeGroup) => ReactElement;
}

/**
 * One of the Desks sidebar's lists, in a collapsible group per desk type (App, Call,
 * Channels, Mailbox, Slack, Social) that has any desks. The groups' headers are drawn as
 * the chat sidebar's sections are, with the type's icon turning into the chevron on hover,
 * and name the type with the coloured badge its desks wear.
 */
export const DeskTypeGroups = <T extends { id: string; type: string | null | undefined }>({
  scope,
  desks,
  activeDeskId,
  isUnread,
  renderDesk,
}: DeskTypeGroupsProps<T>): ReactElement => {
  const { isMobile } = usePlatform();
  const [open, setOpen] = useOpenGroups(scope);
  const groups = useMemo(
    () =>
      GROUPS.map(group => ({
        group,
        desks: desks.filter(desk => deskTypeGroupOf(desk.type) === group),
      })).filter(({ desks: groupDesks }) => groupDesks.length > 0),
    [desks],
  );

  return (
    <Accordion.Root type='multiple' value={open} onValueChange={setOpen} className='space-y-1'>
      {groups.map(({ group, desks: groupDesks }) => {
        const isOpen = open.includes(group.kind);
        const shownWhileClosed = isOpen
          ? undefined
          : groupDesks.find(desk => desk.id === activeDeskId);
        const newsCount = isOpen ? 0 : groupDesks.filter(isUnread).length;
        const Icon = group.icon;
        return (
          <Accordion.Item key={group.kind} value={group.kind}>
            <Accordion.Header asChild>
              <div className='group px-3'>
                <Accordion.Trigger asChild>
                  <button
                    type='button'
                    className='flex items-center gap-2 w-full h-7 text-sidebar-foreground text-xs font-medium'
                    data-track-category='Support'
                    data-track-name='ToggleDeskTypeGroup'
                    data-track-metadata={JSON.stringify({ scope, type: group.kind })}
                  >
                    <span className='size-4 flex items-center justify-center shrink-0'>
                      <Icon
                        size={14}
                        className={cn(group.iconClassName, !isMobile && 'group-hover:hidden')}
                      />
                      {!isMobile && (
                        <ChevronRight
                          strokeWidth={2.33}
                          size={12}
                          className='hidden group-hover:block transition-transform duration-200 group-data-[state=open]:rotate-90'
                        />
                      )}
                    </span>
                    <Badge
                      variant='secondary'
                      className={cn(DESK_TYPE_BADGE_CLASS, group.badgeClassName)}
                    >
                      {group.label}
                    </Badge>
                    {/* No hover on a touch screen, so the chevron stays out after the name,
                        as in the mobile chat sidebar, clear of the desk rows' own chevrons. */}
                    {isMobile && (
                      <ChevronRight
                        strokeWidth={2.33}
                        size={12}
                        className='shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-90'
                      />
                    )}
                    {/* Drawn as the labels below a desk count theirs. */}
                    {newsCount > 0 && (
                      <span className='ml-auto shrink-0 min-w-4 px-1 rounded-full text-center text-[10px] font-semibold leading-4 text-sidebar-accent-foreground'>
                        {newsCount}
                        <span className='sr-only'> with new activity</span>
                      </span>
                    )}
                  </button>
                </Accordion.Trigger>
              </div>
            </Accordion.Header>
            <Accordion.Content>{groupDesks.map(desk => renderDesk(desk, group))}</Accordion.Content>
            {shownWhileClosed && renderDesk(shownWhileClosed, group)}
          </Accordion.Item>
        );
      })}
    </Accordion.Root>
  );
};
