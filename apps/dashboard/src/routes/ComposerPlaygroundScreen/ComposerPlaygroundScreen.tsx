import { ReactElement, useCallback, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AIComposer, type AIComposerAttachment } from '@/components/AIScreen/AIComposer';
import type { ComposerContext } from '@/components/AIScreen/composerContext';
import { XyneAIInputBox } from '@/components/Chat/XyneAISidebar/components/XyneAIInputBox';
import type { ContextSelections } from '@/components/Chat/XyneAISidebar/components/ContextPickerPanel';
import type { ThinkingLevel } from '@/components/Composer/Composer.types';
import { fetchAccessibleClawAgents } from '@/services/clawAgentListService';
import { fetchClawAgentModels } from '@/services/clawAgentModelsService';

// Throwaway: renders the AI home composer and the Ask AI sidebar composer side by
// side so their differences are visible. Submits are logged, never sent.

const EMPTY_SELECTIONS: ContextSelections = {
  channels: [],
  tickets: [],
  canvases: [],
  transcripts: [],
  recordings: [],
  messages: [],
  people: [],
  sharedFiles: [],
  apps: [],
  localFolders: [],
};

interface LogEntry {
  at: string;
  payload: unknown;
}

const stamp = (): string => new Date().toLocaleTimeString();

function PayloadLog({ entries }: { entries: LogEntry[] }): ReactElement {
  return (
    <div className='mt-4 rounded-lg border border-border bg-muted/40 p-3'>
      <div className='mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground'>
        Submit payload (not sent)
      </div>
      {entries.length === 0 ? (
        <div className='text-xs text-muted-foreground'>
          Send something to see what this composer emits.
        </div>
      ) : (
        <pre className='max-h-80 overflow-auto whitespace-pre-wrap break-all text-[11px] leading-relaxed'>
          {entries.map(e => `[${e.at}]\n${JSON.stringify(e.payload, null, 2)}`).join('\n\n')}
        </pre>
      )}
    </div>
  );
}

function Column({
  title,
  subtitle,
  children,
  log,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  log: LogEntry[];
}): ReactElement {
  return (
    <section className='flex min-w-0 flex-1 flex-col rounded-xl border border-border bg-background p-4'>
      <h2 className='text-sm font-semibold text-foreground'>{title}</h2>
      <p className='mb-4 mt-0.5 font-mono text-xs text-muted-foreground'>{subtitle}</p>
      {children}
      <PayloadLog entries={log} />
    </section>
  );
}

function HomeComposerColumn(): ReactElement {
  const [log, setLog] = useState<LogEntry[]>([]);
  const [voiceHost, setVoiceHost] = useState<HTMLElement | null>(null);

  const onSubmit = useCallback(
    (
      text: string,
      attachments?: AIComposerAttachment[],
      context?: ComposerContext,
      trigger?: 'button' | 'enter' | 'programmatic',
    ): void => {
      setLog(prev => [
        {
          at: stamp(),
          payload: {
            text,
            trigger,
            attachments: attachments?.map(a => ({
              ...a,
              data: a.data ? `<${a.data.length} chars>` : a.data,
            })),
            context,
          },
        },
        ...prev,
      ]);
    },
    [],
  );

  return (
    <Column title='AI home composer' subtitle='AIScreen/AIComposer → Composer' log={log}>
      <div ref={setVoiceHost} />
      <AIComposer onSubmit={onSubmit} showAgentSelector hideDisclaimer voiceStageHost={voiceHost} />
    </Column>
  );
}

function SidebarComposerColumn(): ReactElement {
  const [log, setLog] = useState<LogEntry[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [selections, setSelections] = useState<ContextSelections>(EMPTY_SELECTIONS);
  const [agentSlug, setAgentSlug] = useState<string | null>(null);
  const [isAuto, setIsAuto] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel | null>(null);
  const [webSearch, setWebSearch] = useState(false);
  const [deepResearch, setDeepResearch] = useState(false);
  const [createCanvas, setCreateCanvas] = useState(false);
  const [collectionIds, setCollectionIds] = useState<string[]>([]);
  const [fileScopes, setFileScopes] = useState<{ id: string; name: string }[]>([]);
  const [folderScopes, setFolderScopes] = useState<{ id: string; name: string }[]>([]);
  const attachmentsRef = useRef<unknown[]>([]);

  const { data: agents = [] } = useQuery({
    queryKey: ['accessible-claw-agents'],
    queryFn: fetchAccessibleClawAgents,
    staleTime: 60_000,
  });
  const modelSlug = agentSlug ?? 'ask-ai';
  const { data: modelsData, isLoading: modelsLoading } = useQuery({
    queryKey: ['claw-agent-models', modelSlug],
    queryFn: () => fetchClawAgentModels(modelSlug),
    staleTime: 60_000,
  });

  const onSubmit = useCallback(
    (trigger?: 'button' | 'enter'): void => {
      setLog(prev => [
        {
          at: stamp(),
          payload: {
            text: inputValue,
            trigger,
            agentSlug,
            isAuto,
            selectedModel,
            thinkingLevel,
            webSearch,
            deepResearch,
            createCanvas,
            collectionIds,
            fileScopes,
            folderScopes,
            selections,
            attachments: attachmentsRef.current,
          },
        },
        ...prev,
      ]);
      setInputValue('');
    },
    [
      inputValue,
      agentSlug,
      isAuto,
      selectedModel,
      thinkingLevel,
      webSearch,
      deepResearch,
      createCanvas,
      collectionIds,
      fileScopes,
      folderScopes,
      selections,
    ],
  );

  return (
    <Column
      title='Ask AI sidebar composer'
      subtitle='XyneAISidebar/XyneAIInputBox → Composer'
      log={log}
    >
      <XyneAIInputBox
        inputValue={inputValue}
        onInputChange={setInputValue}
        onSubmit={onSubmit}
        onEnterVoiceMode={() =>
          setLog(prev => [{ at: stamp(), payload: 'voice mode requested' }, ...prev])
        }
        agents={agents}
        selectedAgentSlug={agentSlug}
        onSelectAgent={slug => {
          setAgentSlug(slug);
          setIsAuto(false);
          setSelectedModel(null);
        }}
        isAuto={isAuto}
        onSelectAuto={() => setIsAuto(true)}
        models={modelsData?.models ?? []}
        modelsLoading={modelsLoading}
        defaultModel={modelsData?.defaultModel ?? null}
        defaultModelName={modelsData?.defaultModelName ?? null}
        selectedModel={selectedModel}
        onSelectModel={setSelectedModel}
        thinkingLevel={thinkingLevel}
        onSelectThinking={setThinkingLevel}
        webSearchEnabled={webSearch}
        webSearchAccessible
        onWebSearchToggle={() => setWebSearch(v => !v)}
        deepResearchEnabled={deepResearch}
        deepResearchAccessible
        onDeepResearchToggle={() => setDeepResearch(v => !v)}
        createCanvasEnabled={createCanvas}
        onCreateCanvasToggle={() => setCreateCanvas(v => !v)}
        onSelectedCollectionsChange={setCollectionIds}
        fileScopes={fileScopes}
        onFileScopesChange={setFileScopes}
        folderScopes={folderScopes}
        onFolderScopesChange={setFolderScopes}
        onAttachmentsChange={a => {
          attachmentsRef.current = a.map(x => ({ ...x, data: undefined }));
        }}
        onContextSelectionsChange={setSelections}
        selectedChannels={selections.channels}
        selectedTickets={selections.tickets}
        selectedCanvases={selections.canvases}
        selectedTranscripts={selections.transcripts}
        selectedRecordings={selections.recordings}
        selectedMessages={selections.messages ?? []}
        selectedPeople={selections.people ?? []}
        selectedSharedFiles={selections.sharedFiles ?? []}
        selectedApps={selections.apps ?? []}
      />
    </Column>
  );
}

const ComposerPlaygroundScreen = (): ReactElement => (
  <div className='h-full overflow-auto bg-secondary/30 p-6'>
    <div className='mb-4'>
      <h1 className='text-lg font-semibold text-foreground'>Composer playground</h1>
      <p className='text-sm text-muted-foreground'>
        Throwaway dev route. Both AI composers with live agents and models; sends are logged below
        each one instead of starting a run.
      </p>
    </div>
    <div className='flex flex-col gap-4 lg:flex-row lg:items-start'>
      <HomeComposerColumn />
      <SidebarComposerColumn />
    </div>
  </div>
);

export default ComposerPlaygroundScreen;
