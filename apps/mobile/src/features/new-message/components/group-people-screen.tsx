import { useRouter, type Href } from 'expo-router';
import type { ReactElement } from 'react';

import { PeoplePickerScreen } from '@/src/features/people-picker';
import { toast } from '@/src/ui/toast';

import { GROUP_MAX_PEOPLE, GROUP_MIN_PEOPLE, groupPeople } from '../state/group-draft';

/** The second step, pushed by the button. */
const DETAILS_HREF = '/new-message/group-details' as Href;

/**
 * The first step of making a group: who is in it, at least two besides you
 * and at most nine, as the server allows.
 */
export function GroupPeopleScreen(): ReactElement {
  const router = useRouter();
  return (
    <PeoplePickerScreen
      title='New group'
      emptySubtitle={`Add ${GROUP_MIN_PEOPLE} to ${GROUP_MAX_PEOPLE} people`}
      selection={groupPeople}
      fullMessage={`A group can have up to ${GROUP_MAX_PEOPLE} people besides you`}
      onNext={() => {
        if (groupPeople.state$.order.peek().length < GROUP_MIN_PEOPLE) {
          toast.show({
            id: 'new-group-too-few',
            tone: 'warning',
            title: `Add at least ${GROUP_MIN_PEOPLE} people for a group`,
          });
          return;
        }
        // Singular: a double tap that lands before the push settles must not
        // stack the details screen twice.
        router.push(DETAILS_HREF, { dangerouslySingular: true });
      }}
    />
  );
}
