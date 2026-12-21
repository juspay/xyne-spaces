import { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getSoftphone, TELEPHONY_QUERY_KEYS } from '../../../services/clients/telephonyApi';
import { openFloatingDock } from '../CloudAgentDock/CloudAgentDock';
import Tooltip from '../../ui/Tooltip';
import { PhoneDefault } from '@xyne/icons';
import { Button } from '@/components/ui/Button';

/** Calls from an app-desk ticket go through the desk's own call connection. */
export const CallButton = ({ channelId }: { channelId: string }): ReactElement | null => {
  const { data } = useQuery({
    queryKey: TELEPHONY_QUERY_KEYS.softphone(channelId),
    queryFn: () => getSoftphone(channelId),
  });
  const deskConnection = data?.connections.find(
    connection => connection.id === data.deskConnectionId,
  );

  if (!data || !deskConnection) return null;

  return (
    <Tooltip side='bottom' delayDuration={300} content='Call customer and log it to this ticket'>
      <Button
        variant='outline'
        size='iconSm'
        type='button'
        className='flex shrink-0 items-center justify-center rounded-full shadow-md'
        aria-label='Call customer'
        data-track-category='Support'
        data-track-name='OpenOzonetelForTicket'
        onClick={() => openFloatingDock(deskConnection, data.connections)}
      >
        <PhoneDefault size={16} className='shrink-0' />
      </Button>
    </Tooltip>
  );
};
