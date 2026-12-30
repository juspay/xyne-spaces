import { useMemo } from 'react';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { useAllChannels } from '../../hooks/useChannels';
import { useUserGroups } from '../../hooks/useUserGroup';
import { useUsersById } from '../../hooks/useUsers';
import { queries } from '../../zero/queries';
import type { DlpGrantScopeType } from '../../services/dlpService';
import { SCOPE_LABELS } from './DataProtectionScreen.utils';

export interface NamedOption {
  id: string;
  name: string;
}

export interface DlpNames {
  userName: (userId: string) => string;
  groupName: (groupId: string) => string;
  /** "Channel: support" when the place can be named, else the scope with its id. */
  scopeName: (scopeType: DlpGrantScopeType, scopeId: string) => string;
  groups: NamedOption[];
  projects: NamedOption[];
  boards: NamedOption[];
  channels: NamedOption[];
}

/** Names of the people and places a grant can point at, from data the dashboard already holds. */
export const useDlpNames = (): DlpNames => {
  const usersById = useUsersById();
  const userGroups = useUserGroups();
  const allChannels = useAllChannels();
  const [projectRows] = useCachedQuery(queries.getAllProjectsList());
  const [boardRows] = useCachedQuery(queries.getAllBoardsList());

  return useMemo(() => {
    const named = (rows: ReadonlyArray<{ id: string; name?: string | null }>): NamedOption[] =>
      rows.flatMap(row => (row.name ? [{ id: row.id, name: row.name }] : []));
    const groups = named(userGroups);
    const projects = named(projectRows);
    const boards = named(boardRows);
    const channels = named(allChannels);
    const lookup = (options: NamedOption[]): Map<string, string> =>
      new Map(options.map(option => [option.id, option.name]));
    const byScope: Partial<Record<DlpGrantScopeType, Map<string, string>>> = {
      PROJECT: lookup(projects),
      BOARD: lookup(boards),
      CHANNEL: lookup(channels),
    };
    const groupNames = lookup(groups);

    return {
      userName: (userId): string => usersById.get(userId)?.name ?? userId,
      groupName: (groupId): string => groupNames.get(groupId) ?? groupId,
      scopeName: (scopeType, scopeId): string => {
        if (scopeType === 'WORKSPACE' || scopeType === 'CONVERSATION') {
          return SCOPE_LABELS[scopeType];
        }
        return `${SCOPE_LABELS[scopeType]}: ${byScope[scopeType]?.get(scopeId) ?? scopeId}`;
      },
      groups,
      projects,
      boards,
      channels,
    };
  }, [usersById, userGroups, allChannels, projectRows, boardRows]);
};
