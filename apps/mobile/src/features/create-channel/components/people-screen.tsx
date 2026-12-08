import { useRouter, type Href } from 'expo-router';
import type { ReactElement } from 'react';

import { PeoplePickerScreen } from '@/src/features/people-picker';

import { channelPeople } from '../state/draft-store';

/** The second step, pushed by the button. */
const DETAILS_HREF = '/create-channel/details' as Href;

/**
 * The first step of creating a channel: who is in it. Picking is optional —
 * the button goes on with nobody, and people can be added later.
 */
export function PeopleScreen(): ReactElement {
  const router = useRouter();
  return (
    <PeoplePickerScreen
      title='New channel'
      emptySubtitle='Add people'
      selection={channelPeople}
      // Singular: a double tap that lands before the push settles must not
      // stack the details screen twice.
      onNext={() => router.push(DETAILS_HREF, { dangerouslySingular: true })}
    />
  );
}
