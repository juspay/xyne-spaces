import type { PromiseWithServerResult, Zero } from '@rocicorp/zero';
import type { ChannelFilterMode, ChannelSortOrder } from '@xyne/shared';

import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

/** A field update of a section: rename, emoji, collapse, or its filter and sort. */
export type SectionPatch = {
  name?: string;
  emoji?: string | null;
  isCollapsed?: boolean;
  sortOrder?: ChannelSortOrder | null;
  filterMode?: ChannelFilterMode | null;
};

/**
 * The channel list's own mutations, each its mutator's args. Section ops share one row, so they
 * reach the server in the order made (a rename after a create, a create after a delete of the
 * same name); a move waits for them too, so one into a section made offline goes after it.
 */
export type SidebarOpArgs =
  | {
      kind: 'sectionCreate';
      sectionId: string;
      name: string;
      position: string;
      timestamp: number;
      /** For showing the section before the server's row comes; not sent. */
      userId: string;
      workspaceId: string;
    }
  | { kind: 'sectionUpdate'; sectionId: string; patch: SectionPatch; timestamp: number }
  | { kind: 'sectionRemove'; sectionId: string; timestamp: number }
  | {
      kind: 'move';
      channelId: string;
      sectionId: string | null;
      position: string;
      timestamp: number;
    }
  | {
      kind: 'groupPreference';
      /** The row's id if the server has none yet; fixed at enqueue. */
      id: string;
      group: 'channels' | 'starred';
      filterMode?: ChannelFilterMode;
      sortOrder?: ChannelSortOrder;
      timestamp: number;
    };

const KINDS = new Set([
  'sectionCreate',
  'sectionUpdate',
  'sectionRemove',
  'move',
  'groupPreference',
]);
export const isSidebarOp = (args: { kind: string }): args is SidebarOpArgs => KINDS.has(args.kind);

export const SECTIONS_ROW = 'sections';

export const sidebarRowOf = (args: SidebarOpArgs): string =>
  args.kind === 'move'
    ? `move:${args.channelId}`
    : args.kind === 'groupPreference'
      ? 'preference'
      : SECTIONS_ROW;

/**
 * Other rows whose earlier ops an op waits for: a move into a section waits for the section ops
 * (its section may be one made offline), and a move and a star of one channel go in order (a move
 * into a section unstars).
 */
export const sidebarWaitsOn = (args: { kind: string; channelId?: string }): string[] => {
  if (args.kind === 'star') return [`move:${args.channelId ?? ''}`];
  if (args.kind !== 'move') return [];
  const into = (args as Extract<SidebarOpArgs, { kind: 'move' }>).sectionId;
  return into ? [SECTIONS_ROW] : [];
};

export function mutateSidebarOp(zero: Zero, args: SidebarOpArgs): PromiseWithServerResult {
  switch (args.kind) {
    case 'sectionCreate':
      return zero.mutate(
        mutators.channelSection.create({
          id: args.sectionId,
          name: args.name,
          emoji: null,
          position: args.position,
          timestamp: args.timestamp,
        }),
      );
    case 'sectionUpdate':
      return zero.mutate(
        mutators.channelSection.update({
          id: args.sectionId,
          ...args.patch,
          timestamp: args.timestamp,
        }),
      );
    case 'sectionRemove':
      return zero.mutate(
        mutators.channelSection.remove({ id: args.sectionId, timestamp: args.timestamp }),
      );
    case 'move':
      return zero.mutate(
        mutators.channel.moveToSection({
          channelId: args.channelId,
          sectionId: args.sectionId,
          position: args.position,
          timestamp: args.timestamp,
        }),
      );
    case 'groupPreference':
      return zero.mutate(
        mutators.userPreference.setSidebarGroupPreference({
          id: args.id,
          group: args.group,
          ...(args.filterMode !== undefined ? { filterMode: args.filterMode } : {}),
          ...(args.sortOrder !== undefined ? { sortOrder: args.sortOrder } : {}),
          timestamp: args.timestamp,
        }),
      );
  }
}

/** The rows each mutator reads, loaded into Zero before it runs (see `hydrateFor`). */
export function sidebarReads(zero: Zero, args: SidebarOpArgs): Promise<unknown>[] {
  const complete = { type: 'complete' } as const;
  const sections = (): Promise<unknown> => zero.run(queries.userChannelSections({}), complete);
  switch (args.kind) {
    case 'move': {
      const status = zero.run(
        queries.getChannelUserStatus({ channelId: args.channelId }),
        complete,
      );
      return args.sectionId ? [status, sections()] : [status];
    }
    case 'groupPreference':
      return [zero.run(queries.getCurrentUserPreference({}), complete)];
    default:
      return [sections()];
  }
}

/**
 * Whether the server's sections hold the end state of a section op sent before: a create whose
 * section is there (a second create would fail on its own name), a delete or update whose section
 * is gone (nothing left to change). Moves and preferences are safe to repeat.
 */
export function serverSectionsHave(
  sections: readonly { id: string }[],
  args: SidebarOpArgs,
): boolean {
  if (args.kind === 'move' || args.kind === 'groupPreference') return false;
  const has = sections.some(s => s.id === args.sectionId);
  return args.kind === 'sectionCreate' ? has : !has;
}
