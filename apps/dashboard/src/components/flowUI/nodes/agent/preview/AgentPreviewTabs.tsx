import { useState, type ReactElement } from 'react';
import { AgentPreviewKnowledgeTab } from './AgentPreviewKnowledgeTab';
import { AgentPreviewPersonaTab } from './AgentPreviewPersonaTab';
import { AgentPreviewToolsTab } from './AgentPreviewToolsTab';
import {
  AGENT_PREVIEW_TABS,
  type AgentPreviewTab,
  type AgentPreviewTabsProps,
} from './AgentPreviewTabs.types';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';

export function AgentPreviewTabs({ agent, editor }: AgentPreviewTabsProps): ReactElement {
  const [tab, setTab] = useState<AgentPreviewTab>('persona');

  return (
    <div className='flex flex-col gap-5'>
      <Tabs value={tab} onValueChange={value => setTab(value as AgentPreviewTab)}>
        <TabsList aria-label='Agent draft sections'>
          {AGENT_PREVIEW_TABS.map(entry => (
            <TabsTrigger
              key={entry.id}
              value={entry.id}
              className='flex-none'
              data-track-category='Claw Agent Card'
              data-track-name={`Agent draft preview tab: ${entry.label}`}
            >
              {entry.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {tab === 'persona' && <AgentPreviewPersonaTab agent={agent} editor={editor} />}
      {tab === 'tools' && <AgentPreviewToolsTab agent={agent} editor={editor} />}
      {tab === 'knowledge' && <AgentPreviewKnowledgeTab agent={agent} />}
    </div>
  );
}
