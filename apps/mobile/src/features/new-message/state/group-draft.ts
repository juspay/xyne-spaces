import { batch, observable } from '@legendapp/state';

import { createPeopleSelection } from '@/src/features/people-picker/state/people-selection';
import { toast } from '@/src/ui/toast';

/** A group's members besides you: the server's limit for a group DM. */
export const GROUP_MAX_PEOPLE = 9;
/** Fewer is a one-to-one DM, not a group. */
export const GROUP_MIN_PEOPLE = 2;

/** Said when the flow is asked to go on with fewer than `GROUP_MIN_PEOPLE`. */
export function warnTooFewForGroup(): void {
  toast.show({
    id: 'new-group-too-few',
    tone: 'warning',
    title: `Add at least ${GROUP_MIN_PEOPLE} people for a group`,
  });
}

/** Who the group starts with. */
export const groupPeople = createPeopleSelection({ max: GROUP_MAX_PEOPLE });

/** The optional first message, sent as the group is made. */
export const groupMessage$ = observable('');

/** Empties the group being made. Only one flow can be open; it runs on close. */
export function resetGroupDraft(): void {
  batch(() => {
    groupPeople.reset();
    groupMessage$.set('');
  });
}
