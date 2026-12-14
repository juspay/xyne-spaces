import { type ReactElement, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useSelector } from '@xstate/react';
import DraftsPanel from '../../components/Chat/DraftsPanel/DraftsPanel';
import TwinDraftsPanel from '../../components/Chat/DraftsPanel/TwinDraftsPanel';
import SentPanel from '../../components/Chat/SentPanel/SentPanel';
import DelayedMessagesPanel from '../../components/Chat/DelayedMessagesPanel/DelayedMessagesPanel';
import { stateMachineActor } from '../../machines/stateMachine';
import { usePendingDelayedMessagesCount } from '../../hooks/useUserDelayedMessages';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';

type TabValue = 'drafts' | 'twin' | 'scheduled' | 'sent';

const DraftsAndSentPage = (): ReactElement => {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab: TabValue = (searchParams.get('tab') as TabValue) || 'drafts';

  const handleTabChange = useCallback(
    (value: TabValue) => {
      setSearchParams({ tab: value }, { replace: true });
    },
    [setSearchParams],
  );

  const draftsCount = useSelector(stateMachineActor, state => state.context.draftMessages.length);
  const twinDraftsCount = useSelector(stateMachineActor, state => state.context.twinDrafts.length);
  const pendingScheduledCount = usePendingDelayedMessagesCount();

  const tabOptions = [
    { value: 'drafts' as TabValue, label: 'Drafts', count: draftsCount },
    { value: 'twin' as TabValue, label: 'Twin drafts', count: twinDraftsCount },
    { value: 'scheduled' as TabValue, label: 'Scheduled', count: pendingScheduledCount },
    { value: 'sent' as TabValue, label: 'Sent' },
  ];

  return (
    <div className='flex flex-col h-full w-full bg-background'>
      {/* Header with title */}
      <div className='px-6 pt-6 pb-2 bg-background'>
        <div className='flex items-center justify-between'>
          <h2 className='text-xl font-semibold text-foreground'>Drafts &amp; scheduled messages</h2>
        </div>
      </div>

      {/* Tab navigation */}
      {/* The rule is an inset shadow so the active tab's bar sits on it */}
      <div className='px-6 bg-background shadow-[inset_0_-1px_0_0_--theme(--color-border)]'>
        <Tabs value={activeTab} onValueChange={value => handleTabChange(value as TabValue)}>
          <TabsList variant='line' size='lg' aria-label='Drafts and scheduled'>
            {tabOptions.map(tab => (
              <TabsTrigger
                key={tab.value}
                value={tab.value}
                className='flex-none'
                data-testid={`drafts-sent-tab-${tab.value}`}
                data-track-category='DRAFTS_AND_SENT_PAGE'
                data-track-name={`switch-tab-${tab.value}`}
              >
                {tab.label}
                {tab.count !== undefined && <span>{tab.count}</span>}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div data-testid='drafts-sent-content' className='flex-1 min-h-0 overflow-hidden'>
        {activeTab === 'drafts' && <DraftsPanel />}
        {activeTab === 'twin' && <TwinDraftsPanel />}
        {activeTab === 'scheduled' && <DelayedMessagesPanel />}
        {activeTab === 'sent' && <SentPanel />}
      </div>
    </div>
  );
};

DraftsAndSentPage.displayName = 'DraftsAndSentPage';

export default DraftsAndSentPage;
