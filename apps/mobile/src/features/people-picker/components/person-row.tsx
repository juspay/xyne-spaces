import { useValue } from '@legendapp/state/react';
import { memo, useMemo, type ReactElement, type ReactNode } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityRole,
  type AccessibilityState,
} from 'react-native';
import type { User } from '@xyne/shared/machines';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { Avatar } from '@/src/ui';
import { Checkbox } from '@/src/ui/checkbox';
import { haptics } from '@/src/utils/haptics';

import type { PeopleSelection, ToggleResult } from '../state/people-selection';

export const PERSON_ROW_HEIGHT = 64;
const ROW_INSET = 16;

const AVATAR_SIZE = 46;
const AVATAR_GAP = 14;
const BADGE_SIZE = 21;
/** The badge's view, with room for its ring: 24 for 21. */
const BADGE_VIEW = 24;
/** The badge's centre sits this far in from the avatar's bottom-right corner. */
const BADGE_INSET = 7;
const BADGE_OFFSET = AVATAR_SIZE - BADGE_INSET - BADGE_VIEW / 2;

type PersonRowProps = {
  person: User;
  selection: PeopleSelection;
  /** After a tap, with what it did: a pick clears the search; a refused one says why. */
  onToggled: (result: ToggleResult) => void;
};

/**
 * Someone to add: avatar, name and email. A tap picks them or puts them back,
 * shown by a check badge on the avatar's corner.
 *
 * Subscribes to its own person's key in the selection and nothing else, so a
 * pick re-renders one row.
 */
export const PersonRow = memo(function PersonRow({
  person,
  selection,
  onToggled,
}: PersonRowProps): ReactElement {
  const checked = useValue(() => selection.isPersonPicked$(person.id).get() === true);
  const background = useCSSVariable(cssVar('background')) as string;

  return (
    <PersonRowFrame
      person={person}
      accessibilityRole='checkbox'
      accessibilityState={{ checked }}
      onPress={() => {
        const result = selection.togglePerson(person.id);
        if (result !== 'full') void haptics.selection();
        onToggled(result);
      }}
      badge={
        // Keyed by person: a recycled row handed someone else mounts a fresh
        // badge, which draws its state at once instead of animating into it
        // at the list's edge.
        <Checkbox
          key={person.id}
          checked={checked}
          size={BADGE_SIZE}
          cutoutColor={background}
          style={styles.badge}
        />
      }
    />
  );
});

type PersonRowFrameProps = {
  person: User;
  onPress: () => void;
  accessibilityRole: AccessibilityRole;
  accessibilityState?: AccessibilityState | undefined;
  /** Over the avatar's corner: a check badge. */
  badge?: ReactNode;
  /** At the row's end: a spinner while the row's action runs. */
  trailing?: ReactNode;
};

/**
 * A person's row as every people list draws it: avatar, name and email, the
 * row highlighted while pressed. What a tap does is the caller's.
 */
export function PersonRowFrame({
  person,
  onPress,
  accessibilityRole,
  accessibilityState,
  badge,
  trailing,
}: PersonRowFrameProps): ReactElement {
  const highlight = useCSSVariable(cssVar('fill')) as string;
  const userIds = useMemo(() => [person.id], [person.id]);

  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      {...(accessibilityState ? { accessibilityState } : {})}
      accessibilityLabel={person.name}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed ? { backgroundColor: highlight } : null]}
    >
      <View style={styles.avatar}>
        <Avatar userIds={userIds} size={AVATAR_SIZE} />
        {badge}
      </View>
      <View style={styles.text}>
        <Text numberOfLines={1} className='text-h4 font-spaces-medium text-spaces-foreground'>
          {person.name}
        </Text>
        {person.email ? (
          <Text
            numberOfLines={1}
            className='mt-0.5 text-body-xs font-spaces-normal text-spaces-muted'
          >
            {person.email}
          </Text>
        ) : null}
      </View>
      {trailing}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    height: PERSON_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: ROW_INSET,
  },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
  },
  badge: {
    position: 'absolute',
    left: BADGE_OFFSET,
    top: BADGE_OFFSET,
  },
  text: {
    flex: 1,
    minWidth: 0,
    marginLeft: AVATAR_GAP,
  },
});
