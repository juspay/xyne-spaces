import { type ReactElement } from 'react';

import { CallsScreen as NewCallsScreen } from '@/src/features/calls';
import { useFlag } from '@/src/flags';
import CallsScreen from '@/src/screens/tabs/calls-screen';

import { SpacesTabScreen } from './_tab-screen';

/**
 * Route shell. The classic screen is shared with the classic shell; only the
 * chrome around it is per-shell, because the classic shell renders its header
 * above the pager and this one does not have a pager. The new screen owns its
 * layout and needs none.
 */
export default function Screen(): ReactElement {
  if (useFlag('ui.calls')) {
    return <NewCallsScreen />;
  }

  return (
    <SpacesTabScreen tab='calls'>
      <CallsScreen />
    </SpacesTabScreen>
  );
}
