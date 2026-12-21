import { memo, type ReactElement } from 'react';
import type { TicketPriority } from '@xyne/shared';

import { TicketPriorityIcon } from '@/src/ui/icons';

type TicketsPriorityIconProps = {
  priority: TicketPriority;
  size?: number;
};

/** The ticket priority icon, for the desks and channel ticket lists. */
export const TicketsPriorityIcon = memo(function TicketsPriorityIcon({
  priority,
  size = 16,
}: TicketsPriorityIconProps): ReactElement | null {
  return <TicketPriorityIcon priority={priority} size={size} />;
});
