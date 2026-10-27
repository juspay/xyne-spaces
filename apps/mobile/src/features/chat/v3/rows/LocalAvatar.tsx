import { memo, useMemo, type ComponentProps, type ReactElement } from 'react';

import Avatar from '@/src/components/ui/avatar';

import { useLocalUsers } from '../local/directory/useDirectory';

type LocalAvatarProps = Omit<ComponentProps<typeof Avatar>, 'fallbackUsers'>;

/** `<Avatar>` that falls back to the SQLite directory while the app store has no users yet. */
export const LocalAvatar = memo(function LocalAvatar(props: LocalAvatarProps): ReactElement {
  const users = useLocalUsers(props.userIds);
  const fallbackUsers = useMemo(
    () =>
      [...users.values()].map(user => ({ id: user.id, name: user.name, picture: user.picture })),
    [users],
  );
  return <Avatar {...props} fallbackUsers={fallbackUsers} />;
});
