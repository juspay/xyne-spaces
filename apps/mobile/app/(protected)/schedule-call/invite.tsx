import type { ReactElement } from 'react';

import { NewCallScreen } from '@/src/features/calls';

export default function ScheduleCallInviteRoute(): ReactElement {
  return <NewCallScreen mode='invite' />;
}
