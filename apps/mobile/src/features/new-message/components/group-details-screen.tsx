import { useRouter } from 'expo-router';
import type { ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { STEP_BUTTON_CLEARANCE, StepButton, MembersCard } from '@/src/features/people-picker';
import { SETTINGS_PAGE_PADDING_X } from '@/src/features/settings/constants';
import { SettingsFootnote } from '@/src/features/settings/settings-list';
import { SettingsScreen, useSettingsScreenScroll } from '@/src/features/settings/settings-screen';
import { toast } from '@/src/ui/toast';

import { useCreateGroup } from '../hooks/use-create-group';
import { GROUP_MIN_PEOPLE, groupPeople } from '../state/group-draft';
import { MessageCard } from './message-card';

/**
 * The second step: who the group is, and what to say first. The group is
 * named for its members, so there is nothing else to fill in.
 */
export function GroupDetailsScreen(): ReactElement {
  const { create, isCreating } = useCreateGroup({
    onTooFew: () => {
      toast.show({
        id: 'new-group-too-few',
        tone: 'warning',
        title: `Add at least ${GROUP_MIN_PEOPLE} people for a group`,
      });
    },
  });

  return (
    <View style={styles.fill}>
      <SettingsScreen title='New group' layout='list'>
        <Body />
      </SettingsScreen>

      <StepButton
        icon='done'
        accessibilityLabel='Create group'
        busy={isCreating}
        onPress={create}
      />
    </View>
  );
}

/**
 * The cards, in a scroll view that keeps the field being typed in above the
 * keyboard. The message comes after every member, so with a full group it
 * starts low on the screen; it is scrolled up, clear of the button that rides
 * the keyboard too, as it takes focus and as it grows.
 */
function Body(): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { onScroll, contentTop } = useSettingsScreenScroll();

  return (
    <KeyboardAwareScrollView
      onScroll={onScroll}
      bottomOffset={STEP_BUTTON_CLEARANCE}
      keyboardShouldPersistTaps='handled'
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        paddingTop: contentTop,
        paddingBottom: insets.bottom + STEP_BUTTON_CLEARANCE,
        paddingHorizontal: SETTINGS_PAGE_PADDING_X,
      }}
    >
      <MembersCard selection={groupPeople} onAddPeople={() => router.back()} />
      <View style={styles.message}>
        <MessageCard />
      </View>
      <SettingsFootnote>
        If you already have a group with exactly these people, it opens instead.
      </SettingsFootnote>
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  message: {
    marginTop: 12,
  },
});
