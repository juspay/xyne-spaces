import { useValue } from '@legendapp/state/react';
import { memo, useMemo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { User } from '@xyne/shared/machines';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { Avatar } from '@/src/ui';
import { Checkbox } from '@/src/ui/checkbox';
import { haptics } from '@/src/utils/haptics';

import { isPicked$, togglePerson } from '../state/draft-store';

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
  /** After a pick: the screen clears its search, ready for the next name. */
  onPicked: () => void;
};

/**
 * Someone to add: avatar, name and email. A tap picks them or puts them back,
 * shown by a check badge on the avatar's corner.
 *
 * Subscribes to its own person's key in the draft and nothing else, so a pick
 * re-renders one row.
 */
export const PersonRow = memo(function PersonRow({
  person,
  onPicked,
}: PersonRowProps): ReactElement {
  const checked = useValue(() => isPicked$(person.id).get() === true);
  const background = useCSSVariable(cssVar('background')) as string;
  const highlight = useCSSVariable(cssVar('highlight')) as string;
  const userIds = useMemo(() => [person.id], [person.id]);

  return (
    <Pressable
      accessibilityRole='checkbox'
      accessibilityState={{ checked }}
      accessibilityLabel={person.name}
      onPress={() => {
        void haptics.selection();
        togglePerson(person.id);
        onPicked();
      }}
      style={({ pressed }) => [styles.row, pressed ? { backgroundColor: highlight } : null]}
    >
      <View style={styles.avatar}>
        <Avatar userIds={userIds} size={AVATAR_SIZE} />
        {/*
         * Keyed by person: a recycled row handed someone else mounts a fresh
         * badge, which draws its state at once instead of animating into it
         * at the list's edge.
         */}
        <Checkbox.Mark
          key={person.id}
          checked={checked}
          size={BADGE_SIZE}
          color='transparent'
          cutoutColor={background}
          style={styles.badge}
        />
      </View>
      <View style={styles.text}>
        <Text numberOfLines={1} className='text-[16px] font-medium text-spaces-foreground'>
          {person.name}
        </Text>
        {person.email ? (
          <Text numberOfLines={1} className='mt-0.5 text-[13px] text-spaces-muted'>
            {person.email}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
});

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
