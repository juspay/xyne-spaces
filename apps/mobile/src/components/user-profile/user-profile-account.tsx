import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Keyboard, Platform, Text, type TextInput } from 'react-native';
import DateTimePicker, {
  DateTimePickerAndroid,
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { Cake, Calendar, Hash, LogOut, Mail, MapPin, Phone } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import Avatar from '@/src/components/ui/avatar';
import { useAuth } from '@/src/contexts/AuthContext';
import { cssVar } from '@/src/design-system';
import {
  SettingsCard,
  SettingsFootnote,
  SettingsIconTile,
  SettingsRow,
  SettingsRowInput,
  SettingsSectionHeader,
  SettingsTextField,
} from '@/src/features/settings/settings-list';
import { useSettingsSaveButton } from '@/src/features/settings/settings-screen';
import { useEmployeeDetails } from '@/src/hooks/useEmployeeDetails';
import { useUser } from '@/src/hooks/useUsers';
import { useZero } from '@/src/hooks/useZero';
import { haptics } from '@/src/utils/haptics';
import { showMessageToast } from '@/src/utils/toast';

import { useUserProfile } from './user-profile-context';
import { formatDate, formatRelativeYears } from './utils/formatters';
import {
  DISPLAY_NAME_MAX_LENGTH,
  PHONE_NUMBER_MAX_LENGTH,
  trySaveProfile,
  validateBirthDate,
  validateProfileField,
} from './utils/profile-fields';

const copyToClipboard = async (value: string, label: string): Promise<void> => {
  try {
    await Clipboard.setStringAsync(value);
    void haptics.success();
    showMessageToast(`Copied ${label}`, 'success');
  } catch {
    showMessageToast(`Unable to copy ${label}`, 'error');
  }
};

/**
 * The signed-in user's own profile, as cards they edit in place: the display
 * name as a field, then their details as rows. The phone number edits in its
 * row, the birthday opens the date picker, and what comes from sign-in copies.
 */
export function Account(): ReactElement | null {
  const router = useRouter();
  const { signOut } = useAuth();
  const { userId, user, profile } = useUserProfile();
  const profileId = profile?.id;
  const zero = useZero();
  const employeeLocation = useEmployeeDetails(user?.email);
  const manager = useUser(profile?.manager ?? '');
  const muted = useCSSVariable(cssVar('muted')) as string;

  const [displayName, setDisplayName] = useState<string | null>(null);
  const [isNameFocused, setIsNameFocused] = useState(false);
  const [phoneDraft, setPhoneDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const phoneInputRef = useRef<TextInput>(null);
  const isEditingPhone = phoneDraft !== null;

  // The row turns into a field when tapped; put the cursor in it.
  useEffect(() => {
    if (isEditingPhone) phoneInputRef.current?.focus();
  }, [isEditingPhone]);

  const savedDisplayName = profile?.displayName ?? '';
  const savedPhone = profile?.phoneNumber ?? '';
  const nameValue = displayName ?? savedDisplayName;
  const nameChanged = displayName !== null && displayName.trim() !== savedDisplayName;
  const phoneChanged = phoneDraft !== null && phoneDraft.trim() !== savedPhone;

  /** Saves the name and the phone number as edited, together. */
  const saveEdits = async (): Promise<void> => {
    const nextName = (displayName ?? savedDisplayName).trim();
    const nextPhone = (phoneDraft ?? savedPhone).trim();
    const problem =
      (nameChanged ? validateProfileField('displayName', nextName) : null) ??
      (phoneChanged ? validateProfileField('phoneNumber', nextPhone) : null);
    if (problem) {
      void haptics.error();
      setError(problem);
      return;
    }

    const saved = await trySaveProfile(zero, profileId, {
      ...(nameChanged ? { displayName: nextName || null } : {}),
      ...(phoneChanged ? { phoneNumber: nextPhone || null } : {}),
    });
    if (!saved) {
      void haptics.error();
      setError('Failed to save. Please try again.');
      return;
    }
    void haptics.success();
    Keyboard.dismiss();
    setDisplayName(null);
    setPhoneDraft(null);
    setError(null);
  };

  // While anything is edited, the header carries a check that saves it.
  useSettingsSaveButton(
    'Save account details',
    nameChanged || phoneChanged ? (): void => void saveEdits() : null,
  );

  if (!user) return null;

  const saveBirthDate = async (date: Date): Promise<void> => {
    const problem = validateBirthDate(date);
    if (problem) {
      setError(problem);
      return;
    }
    if (!(await trySaveProfile(zero, profileId, { dob: date.getTime() }))) {
      setError('Failed to save your birthday. Please try again.');
      return;
    }
    void haptics.success();
    setError(null);
  };

  const onBirthDateChange = (event: DateTimePickerEvent, date?: Date): void => {
    if (event.type === 'set' && date) void saveBirthDate(date);
  };

  const birthDate = profile?.dob ? new Date(profile.dob) : null;
  const pickerBounds = {
    maximumDate: new Date(),
    minimumDate: new Date(new Date().getFullYear() - 100, 0, 1),
  };

  const location = employeeLocation?.current_location;
  const landmark = employeeLocation?.current_landmark;

  return (
    <>
      <SettingsCard>
        <SettingsSectionHeader>Display name</SettingsSectionHeader>
        <SettingsTextField
          accessibilityLabel='Display name'
          value={nameValue}
          onChangeText={setDisplayName}
          onFocus={() => setIsNameFocused(true)}
          onBlur={() => setIsNameFocused(false)}
          onSubmitEditing={() => void saveEdits()}
          placeholder={user.name ?? 'Display name'}
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          autoCapitalize='words'
          trailing={
            isNameFocused ? (
              <Text style={{ color: muted, fontSize: 16 }}>
                {DISPLAY_NAME_MAX_LENGTH - nameValue.length}
              </Text>
            ) : null
          }
        />
      </SettingsCard>
      <SettingsFootnote>
        {user.name
          ? `Shown in place of ${user.name}, the name you signed in with.`
          : 'Shown in place of the name you signed in with.'}
      </SettingsFootnote>

      <SettingsCard>
        <SettingsSectionHeader>Your info</SettingsSectionHeader>
        <SettingsRow
          leading={<SettingsIconTile icon={Phone} color='green' />}
          title={profile?.phoneNumber || 'Add phone number'}
          subtitle={profile?.phoneNumber ? 'Tap to change phone number' : undefined}
          onPress={
            phoneDraft === null ? (): void => setPhoneDraft(profile?.phoneNumber ?? '') : undefined
          }
          content={
            phoneDraft === null ? undefined : (
              <SettingsRowInput
                accessibilityLabel='Phone number'
                value={phoneDraft}
                onChangeText={setPhoneDraft}
                // Left untouched, the row goes back to showing the number.
                onBlur={() => {
                  if (!phoneChanged) setPhoneDraft(null);
                }}
                onSubmitEditing={() => void saveEdits()}
                placeholder='Phone number'
                keyboardType='phone-pad'
                maxLength={PHONE_NUMBER_MAX_LENGTH}
                ref={phoneInputRef}
              />
            )
          }
        />
        {user.email ? (
          <SettingsRow
            leading={<SettingsIconTile icon={Mail} color='orange' />}
            title={user.email}
            subtitle='Email · tap to copy'
            onPress={() => void copyToClipboard(user.email ?? '', 'email')}
          />
        ) : null}
        <SettingsRow
          leading={<SettingsIconTile icon={Cake} color='blue' />}
          title={birthDate ? formatDate(birthDate.getTime()) : 'Add birthday'}
          subtitle={birthDate ? 'Birthday' : undefined}
          onPress={
            Platform.OS === 'android'
              ? (): void =>
                  DateTimePickerAndroid.open({
                    value: birthDate ?? new Date(),
                    mode: 'date',
                    onChange: onBirthDateChange,
                    ...pickerBounds,
                  })
              : undefined
          }
          trailing={
            Platform.OS === 'ios' ? (
              <DateTimePicker
                value={birthDate ?? new Date()}
                mode='date'
                display='compact'
                onChange={onBirthDateChange}
                {...pickerBounds}
              />
            ) : null
          }
        />
        {profile?.joinedOn ? (
          <SettingsRow
            leading={<SettingsIconTile icon={Calendar} color='purple' />}
            title={`${formatDate(profile.joinedOn)} ${formatRelativeYears(profile.joinedOn)}`.trim()}
            subtitle='Start date'
          />
        ) : null}
        {location ? (
          <SettingsRow
            leading={<SettingsIconTile icon={MapPin} color='cyan' />}
            title={location}
            subtitle={landmark ? `Landmark: ${landmark}` : 'Current location'}
          />
        ) : null}
        <SettingsRow
          leading={<SettingsIconTile icon={Hash} color='gray' />}
          title={userId}
          subtitle='User ID · tap to copy'
          onPress={() => void copyToClipboard(userId, 'user ID')}
        />
      </SettingsCard>
      {error ? <SettingsFootnote tone='error'>{error}</SettingsFootnote> : null}

      {manager ? (
        <SettingsCard>
          <SettingsSectionHeader>Manager</SettingsSectionHeader>
          <SettingsRow
            leading={<Avatar userIds={[manager.id]} size={28} />}
            title={manager.name ?? 'Manager'}
            onPress={() => router.push(`/profile/${manager.id}`)}
          />
        </SettingsCard>
      ) : null}

      <SettingsCard>
        <SettingsRow
          leading={<SettingsIconTile icon={LogOut} color='red' />}
          title='Sign out'
          destructive
          onPress={() => {
            // No confirmation step, so it gets the heavier warning haptic.
            void haptics.warning();
            void signOut();
          }}
        />
      </SettingsCard>
    </>
  );
}
