import { useValue } from '@legendapp/state/react';
import { UserPlus } from 'lucide-react-native';
import { useMemo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import {
  SettingsCard,
  SettingsIconTile,
  SettingsRow,
  SettingsSectionHeader,
} from '@/src/features/settings/settings-list';
import { SETTINGS_ROW_HEIGHT, SETTINGS_ROW_INSET } from '@/src/features/settings/constants';
import { useUser } from '@/src/hooks/useUsers';
import { Avatar } from '@/src/ui';
import { CloseGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

import type { PeopleSelection } from '../state/people-selection';

const AVATAR_SIZE = 40;

/**
 * Who something starts with, each removable, and a way back to add more.
 * With nobody picked it is just that way back.
 */
type MembersCardProps = {
  selection: PeopleSelection;
  /** Back to the people list. */
  onAddPeople: () => void;
};

export function MembersCard({ selection, onAddPeople }: MembersCardProps): ReactElement {
  const order = useValue(selection.state$.order);
  const count = order.length;

  return (
    <SettingsCard>
      {count > 0 ? (
        <SettingsSectionHeader>
          {count === 1 ? '1 member' : `${count} members`}
        </SettingsSectionHeader>
      ) : null}
      {order.map(id => (
        <MemberRow key={id} id={id} onRemove={selection.removePerson} />
      ))}
      <SettingsRow
        leading={<SettingsIconTile icon={UserPlus} color='blue' />}
        title={count > 0 ? 'Add more people' : 'Add people'}
        onPress={onAddPeople}
      />
    </SettingsCard>
  );
}

function MemberRow({ id, onRemove }: { id: string; onRemove: (id: string) => void }): ReactElement {
  const person = useUser(id);
  const muted = useCSSVariable(cssVar('muted')) as string;
  const userIds = useMemo(() => [id], [id]);
  const name = person?.name ?? '';

  return (
    <View style={styles.row}>
      <Avatar userIds={userIds} size={AVATAR_SIZE} />
      <View style={styles.text}>
        <Text numberOfLines={1} className='text-h4 font-spaces-normal text-spaces-foreground'>
          {name}
        </Text>
        {person?.email ? (
          <Text
            numberOfLines={1}
            className='mt-0.5 text-body-xs font-spaces-normal text-spaces-muted'
          >
            {person.email}
          </Text>
        ) : null}
      </View>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`Remove ${name}`}
        hitSlop={10}
        onPress={() => {
          void haptics.selection();
          onRemove(id);
        }}
        className='h-8 w-8 items-center justify-center rounded-full active:opacity-pressed'
      >
        <CloseGlyph size={ICON_SIZE.md} color={muted} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    height: SETTINGS_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: SETTINGS_ROW_INSET,
    paddingRight: 12,
  },
  text: {
    flex: 1,
    minWidth: 0,
    marginLeft: 14,
  },
});
