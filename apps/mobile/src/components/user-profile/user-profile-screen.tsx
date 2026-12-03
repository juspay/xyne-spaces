import type { ReactElement } from 'react';
import { View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

import { useAuth } from '@/src/contexts/AuthContext';
import { SETTINGS_PAGE_PADDING_X } from '@/src/features/settings/constants';
import { SettingsScreen, useSettingsScreenScroll } from '@/src/features/settings/settings-screen';
import { useUser } from '@/src/hooks/useUsers';

import { UserProfile, useUserProfile } from './user-profile';
import { UserProfileSkeleton } from './user-profile-skeleton';

const KEYBOARD_BOTTOM_OFFSET = 16;

const Body = (): ReactElement => {
  const { user, isOwnProfile } = useUserProfile();
  const { onScroll, contentTop, contentBottom, setRevealOffset } = useSettingsScreenScroll();
  if (!user) return <UserProfileSkeleton />;

  return (
    <KeyboardAwareScrollView
      onScroll={onScroll}
      bottomOffset={KEYBOARD_BOTTOM_OFFSET}
      keyboardShouldPersistTaps='handled'
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        paddingTop: contentTop + (isOwnProfile ? 4 : 0),
        paddingBottom: contentBottom,
        paddingHorizontal: isOwnProfile ? SETTINGS_PAGE_PADDING_X : 16,
      }}
    >
      {isOwnProfile ? (
        <UserProfile.Account />
      ) : (
        <>
          <View className='items-center px-4 pb-7 pt-2'>
            <UserProfile.Header />
            <View
              className='mt-4 w-full'
              onLayout={event => {
                // The name comes into the header once the one on the page has gone under it.
                const { y, height } = event.nativeEvent.layout;
                setRevealOffset(y + height);
              }}
            >
              <UserProfile.Identity />
            </View>
            <UserProfile.Status className='mt-2' />
            <UserProfile.Actions className='mt-6 w-full' />
          </View>
          <UserProfile.Manager />
          <UserProfile.Contact className='mt-7' />
          <UserProfile.Dates className='mt-7' />
          <UserProfile.CommonChannels className='mt-7' />
        </>
      )}
    </KeyboardAwareScrollView>
  );
};

type UserProfileScreenProps = {
  userId: string;
};

/**
 * A person's profile under the floating glass header. Your own is the Account
 * page, which you edit in place; anyone else's opens with their photo and
 * name, and the name comes into the header as it scrolls under it.
 */
const UserProfileScreen = ({ userId }: UserProfileScreenProps): ReactElement => {
  const { user: authUser } = useAuth();
  const person = useUser(userId);
  const isOwnProfile = authUser?.user_id === userId;

  return (
    <SettingsScreen
      title={isOwnProfile ? 'Account' : (person?.name ?? 'Profile')}
      layout='list'
      revealTitleOnScroll={!isOwnProfile}
    >
      <UserProfile.Root userId={userId}>
        <Body />
      </UserProfile.Root>
    </SettingsScreen>
  );
};
UserProfileScreen.displayName = 'UserProfileScreen';

export { UserProfileScreen };
