import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';

import { useLocation, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AIShell } from '../../../components/AIScreen/AIShell';
import ClawAgentCreateV2 from '../library/agents/create/ClawAgentCreateV2';
import { AgentDraftBuilderPanel } from '../library/agents/create/AgentDraftBuilderPanel';
import {
  COLORS,
  INITIAL_WIZARD_STATE,
  type WizardState,
} from '../../ClawAgentsScreen/create/wizardState';
import { useAIChatHandoff } from '../useAIChatHandoff';
import { useClawAgentDetail } from '../../../hooks/useClawAgentDetail';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import { linkAgentToHub } from '../../../hooks/useCreateClawAgent';
import { wizardStateFromAgent } from '../library/agents/create/agentDraft';
import { Button } from '@/components/ui/Button';

const AUTOSAVE_DELAY_MS = 1200;

/** Set by the Agent Hub inside an SDLC hub: what happens to the agent there. */
export interface AgentCreateState {
  hubNote?: string;
}

const freshDraft = (): WizardState => ({
  ...INITIAL_WIZARD_STATE,
  color: COLORS[Math.floor(Math.random() * COLORS.length)] ?? INITIAL_WIZARD_STATE.color,
});

const AIAgentCreateScreen = (): ReactElement => {
  const { onCreateChat, onSelectSession } = useAIChatHandoff();
  const location = useLocation();
  const hubNote = (location.state as AgentCreateState | null)?.hubNote;

  const [draft, setDraft] = useState<WizardState>(freshDraft);

  const saveRef = useRef<((options?: { quiet?: boolean }) => Promise<void>) | null>(null);
  const createdRef = useRef(false);

  const [editTick, setEditTick] = useState(0);
  const applyPatch = useCallback((patch: Partial<WizardState>) => {
    setDraft(prev => ({ ...prev, ...patch }));
    setEditTick(tick => tick + 1);
  }, []);

  const autosaveTick = useDebouncedValue(editTick, AUTOSAVE_DELAY_MS);
  useEffect(() => {
    if (autosaveTick === 0 || !createdRef.current) return;
    void saveRef.current?.({ quiet: true }).catch(() => {});
  }, [autosaveTick]);

  const [instructionsPatchNonce, setInstructionsPatchNonce] = useState(0);

  const [aiBusy, setAiBusy] = useState(false);
  // One message channel into the chat, for its welcome picks and the form's AI buttons.
  const [aiAsk, setAiAsk] = useState<{ query: string; nonce: number } | null>(null);
  const askAi = useCallback((query: string) => setAiAsk({ query, nonce: Date.now() }), []);

  const [createdSlug, setCreatedSlug] = useState<string | null>(null);
  const {
    data: createdAgent,
    isError: createdAgentFailed,
    refetch: refetchCreatedAgent,
  } = useClawAgentDetail(createdSlug ?? undefined);

  const queryClient = useQueryClient();
  // Created from an SDLC hub: the chat card creates it, so link it to the hub here.
  const sdlcChannelId = useSearchParams()[0].get('sdlcChannelId');
  const syncedSlugRef = useRef<string | null>(null);
  useEffect(() => {
    if (!createdAgent || syncedSlugRef.current === createdAgent.slug) return;
    syncedSlugRef.current = createdAgent.slug;
    setDraft(wizardStateFromAgent(createdAgent));
    if (sdlcChannelId) void linkAgentToHub(queryClient, sdlcChannelId, createdAgent);
  }, [createdAgent, sdlcChannelId, queryClient]);

  const registerSave = useCallback(
    (save: ((options?: { quiet?: boolean }) => Promise<void>) | null) => {
      saveRef.current = save;
    },
    [],
  );
  const requestSave = useCallback(async (): Promise<void> => {
    if (!saveRef.current) throw new Error('The setup form is not ready yet.');
    await saveRef.current();
  }, []);

  createdRef.current = createdSlug !== null;
  const applyAiPatch = useCallback((patch: Partial<WizardState>) => {
    setDraft(prev => ({ ...prev, ...patch }));
    if (patch.systemPrompt !== undefined && !createdRef.current) {
      setInstructionsPatchNonce(n => n + 1);
    }
  }, []);

  const [collapseSignal, setCollapseSignal] = useState(0);
  const collapsed = useRef(false);
  useEffect(() => {
    if (collapsed.current) return;
    collapsed.current = true;
    setCollapseSignal(n => n + 1);
  }, []);

  return (
    <AIShell
      onCreateChat={onCreateChat}
      onSelectSession={onSelectSession}
      workspaceOpen
      collapseSignal={collapseSignal}
      workspacePanel={
        <AgentDraftBuilderPanel
          draft={draft}
          ask={aiAsk}
          onAsk={askAi}
          onApplyPatch={applyAiPatch}
          onBusyChange={setAiBusy}
          onAgentCreated={setCreatedSlug}
          createdSlug={createdSlug}
          savedAgent={createdAgent}
          onRequestSave={requestSave}
        />
      }
    >
      <main
        data-id='ai-agent-create-view'
        className='relative flex h-full flex-1 flex-col overflow-hidden'
      >
        {createdSlug && createdAgentFailed && (
          <div className='mx-auto flex w-full max-w-[720px] items-center justify-between gap-3 px-6 pt-4'>
            <p className='text-sm text-muted-foreground'>
              <span className='font-medium text-foreground'>{createdSlug}</span> was created, but
              loading it back failed, so it can&apos;t be edited here yet.
            </p>
            <Button
              variant='outline'
              size='default'
              type='button'
              onClick={() => void refetchCreatedAgent()}
              className='shrink-0'
              data-track-category='Claw Agents'
              data-track-name='Create agent v2: retry loading created agent'
            >
              Retry
            </Button>
          </div>
        )}
        <ClawAgentCreateV2
          draft={draft}
          onDraftChange={applyPatch}
          busy={aiBusy}
          instructionsPatchNonce={instructionsPatchNonce}
          registerSave={registerSave}
          onAskAi={askAi}
          pageBar={{
            title: createdAgent ? createdAgent.name : 'Create agent',
            hint: createdAgent
              ? 'Created. Changes you or Xyne AI make here save automatically.'
              : hubNote,
          }}
          {...(createdAgent ? { agent: createdAgent } : {})}
        />
      </main>
    </AIShell>
  );
};

export default AIAgentCreateScreen;
