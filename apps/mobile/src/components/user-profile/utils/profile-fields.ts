import { v4 as uuidv4 } from 'uuid';

import { mutators } from '@/src/zero/mutators';
import type { useZero } from '@/src/hooks/useZero';

export type EditableProfileField = 'displayName' | 'phoneNumber';

export const DISPLAY_NAME_MAX_LENGTH = 50;
export const PHONE_NUMBER_MAX_LENGTH = 15;

/** Why a value can't be saved, or `null` if it can. An empty value clears the field. */
export const validateProfileField = (field: EditableProfileField, value: string): string | null => {
  if (!value.trim()) return null;
  if (field === 'phoneNumber' && !/^\+?[1-9]\d{9,14}$/.test(value)) {
    return 'Please enter a valid phone number';
  }
  if (field === 'displayName' && value.length > DISPLAY_NAME_MAX_LENGTH) {
    return 'Display name must be less than 50 characters';
  }
  return null;
};

/** Why a birth date can't be saved, or `null` if it can. */
export const validateBirthDate = (date: Date): string | null => {
  const today = new Date();
  if (date > today) return 'Date of birth cannot be in the future';

  let age = today.getFullYear() - date.getFullYear();
  const monthDifference = today.getMonth() - date.getMonth();
  if (monthDifference < 0 || (monthDifference === 0 && today.getDate() < date.getDate())) {
    age--;
  }
  if (age < 1 || age > 100) return 'Please enter a valid date of birth (age 1-100)';
  return null;
};

type ProfileChanges = { displayName?: string | null; phoneNumber?: string | null; dob?: number };

/** Saves fields of the signed-in user's profile, creating the profile if it has none yet. */
export const saveProfile = async (
  zero: ReturnType<typeof useZero>,
  profileId: string | undefined,
  changes: ProfileChanges,
): Promise<void> => {
  const result = await zero.mutate(
    mutators.userProfile.upsert({
      ...changes,
      timestamp: Date.now(),
      profileId: profileId ?? uuidv4(),
    }),
  ).server;
  if (result.type === 'error') throw new Error(result.error.message);
};

/** As `saveProfile`, reporting whether it saved rather than throwing. */
export const trySaveProfile = async (
  zero: ReturnType<typeof useZero>,
  profileId: string | undefined,
  changes: ProfileChanges,
): Promise<boolean> => {
  try {
    await saveProfile(zero, profileId, changes);
    return true;
  } catch {
    return false;
  }
};
