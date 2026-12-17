import { createPeopleSelection } from '@/src/features/people-picker/state/people-selection';

/**
 * The people picked on the New call screen, for its rows and its recents to
 * share. One flow at a time; the screen empties it as it closes.
 */
export const newCallPeople = createPeopleSelection();
