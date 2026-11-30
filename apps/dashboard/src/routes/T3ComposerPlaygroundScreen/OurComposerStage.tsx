import { ReactElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { Cube, MultipleCrossCancelDefault } from '@xyne/icons';
import { useQuery } from '@tanstack/react-query';
import {
  ComposerAttachButton,
  ComposerAttachments,
  ComposerMicButton,
  openComposerTrigger,
  buildAiRequestPreview,
  ComposerModelPicker,
  modelProviderFor,
  useComposerModels,
  type ModelChoice,
  ComposerPermissionPicker,
  DEFAULT_RUNTIME_MODE,
  resolveCompatibleRuntimeMode,
  type RuntimeMode,
  composerText,
  type AiRequestPreview,
  ComposerBranchPicker,
  ComposerEditor,
  ComposerFolderPicker,
  ComposerSendButton,
  ComposerShell,
  ComposerWorkspacePicker,
  hasLocalGit,
  useAttachedFolders,
  useGitBranches,
  useLocalFolderPicker,
  useContextMentions,
  useSlashCommands,
  type ComposerGitRef,
  type ComposerProject,
  type ComposerWorkspaceMode,
} from '@/components/UnifiedComposer';
import { commandsForSurface } from '@xyne/shared/commands';
import { toast } from 'sonner';
import type { ContextSelections } from '@/components/Chat/XyneAISidebar/components/ContextPickerPanel';
import { addPicked, pickedRefsOf, removePicked } from '@/components/Composer/Composer.utils';
import type {
  ActiveTrigger,
  ContextRef,
  KnowledgeSelection,
  PickedContext,
} from '@/components/Composer/Composer.types';
import {
  AgentPicker,
  AgentsSubmenu,
  PlusMenu,
  PlusMenuChoice,
} from '@/components/Composer/ComposerControls';
import type { ComposerAgentControl } from '@/components/Composer/Composer.types';
import { SANDBOX_MODE_OPTIONS, type SandboxMode } from '@/components/AIScreen/SandboxModeSwitch';
import { DEFAULT_AGENT_SLUG } from '@/hooks/useSelectedAgent';
import { fetchAccessibleClawAgents } from '@/services/clawAgentListService';
import { CollectionsSubmenu } from '@/components/Composer/ComposerCollections';
import { ComposerGlow } from '@/components/Composer/ComposerGlow';
import { useComposerAttachments } from '@/components/Composer/useComposerAttachments';
import { MediaViewer } from '@/components/ui/files';
import { VoiceInput, type VoiceInputHandle } from '@/components/ui/InputBox/VoiceInput';
import { apiInstance } from '@/services/clients/apiClient';
import { cn } from '@/utils/classNames';
import './composerLayers.css';

// Sample data for the browser, where there is no desktop app to read folders.
const SAMPLE_PROJECTS: ComposerProject[] = [
  { name: 'xyne-spaces', path: '~/Documents/Git/Work/xyne-spaces', branch: 'main' },
  { name: 't3code', path: '~/Documents/Git/Work/t3code', branch: 'main' },
];
const NO_SELECTIONS: ContextSelections = {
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

interface AiConfig {
  webSearchAccessible: boolean;
  deepResearchAccessible: boolean;
}

const NO_KNOWLEDGE: KnowledgeSelection = { collections: [], folders: [], files: [] };

const SAMPLE_REFS: ComposerGitRef[] = [
  { name: 'main', current: true, isDefault: true },
  { name: 'feat/unified-composer', worktree: true },
  { name: 'fix/local-harness-folder' },
  { name: 'origin/main', remote: true },
];

/** Our composer, built from scratch on the shared shell. Uses the app's own theme. */
export function OurComposerStage(): ReactElement {
  const [isEmpty, setIsEmpty] = useState(true);
  const slashCommands = useMemo(() => commandsForSurface('ai-screen'), []);
  const slash = useSlashCommands(slashCommands);
  // "@" context, kept the way the AI composer keeps it (same caps, same request fields).
  const [selections, setSelections] = useState<ContextSelections>(NO_SELECTIONS);
  const selectionsRef = useRef(selections);
  selectionsRef.current = selections;
  const pickedRefs = useMemo(() => pickedRefsOf(selections), [selections]);
  const mentions = useContextMentions({
    pickedRefs,
    onPick: useCallback((item: PickedContext): boolean => {
      const result = addPicked(selectionsRef.current, item);
      if ('error' in result) {
        toast.error(result.error, { duration: 2500 });
        return false;
      }
      selectionsRef.current = result.next;
      setSelections(result.next);
      return true;
    }, []),
    onUnpick: useCallback((ref: ContextRef): void => {
      setSelections(s => removePicked(s, ref));
    }, []),
  });
  // Desktop app: real attached folders and their git branches. Browser: sample data.
  const live = hasLocalGit();
  const attached = useAttachedFolders();
  const [picked, setPicked] = useState<ComposerProject[]>([]);
  const [chosen, setChosen] = useState<ComposerProject | null>(null);
  const projects = useMemo(() => {
    const base = live ? attached.folders : SAMPLE_PROJECTS;
    return [...picked, ...base.filter(b => !picked.some(p => p.path === b.path))];
  }, [live, attached.folders, picked]);
  const project = chosen ?? projects[0] ?? null;

  const [workspace, setWorkspace] = useState<ComposerWorkspaceMode>('checkout');
  const git = useGitBranches(live ? (project?.path ?? null) : null);
  const [created, setCreated] = useState<ComposerGitRef[]>([]);
  const baseRefs = live ? git.refs : SAMPLE_REFS;
  const refs = [...created.filter(c => !baseRefs.some(r => r.name === c.name)), ...baseRefs];
  const [branchPick, setBranchPick] = useState<string | null>(null);
  const branch = branchPick ?? (live ? git.current : 'main') ?? project?.branch ?? 'main';
  const [startFromRemote, setStartFromRemote] = useState(false);

  // A different folder starts from its own checked-out branch.
  useEffect(() => {
    setBranchPick(null);
    setCreated([]);
  }, [project?.path]);

  const selectProject = useCallback((p: ComposerProject) => {
    setPicked(prev => [p, ...prev.filter(x => x.path !== p.path)]);
    setChosen(p);
  }, []);
  const folderPicker = useLocalFolderPicker(selectProject);
  const [exploded, setExploded] = useState(false);
  const [lipTone, setLipTone] = useState<'muted' | 'surface'>('surface');

  // Permissions, as in T3 Code. Claude Code and Codex both support every mode, so no
  // provider narrows the list here (a provider that reports none supports all four).
  const [runtimeModePick, setRuntimeModePick] = useState<RuntimeMode>(DEFAULT_RUNTIME_MODE);
  const compatible = resolveCompatibleRuntimeMode(runtimeModePick, undefined);
  const runtimeMode = compatible.mode;
  const runtimeModeOptions = compatible.modes.map(mode => ({ mode }));

  // The agent, picked as on the AI page ("Agents ›" in the "+" menu, the pill to switch or
  // go back). Kept here, not in the AI page's shared selection, so the playground never
  // changes what the AI page has picked. Starts on the AI page's default agent.
  const { data: agents = [] } = useQuery({
    queryKey: ['accessible-claw-agents'],
    queryFn: fetchAccessibleClawAgents,
    staleTime: 5 * 60 * 1000,
  });
  const [agentPick, setAgentPick] = useState<string | null | undefined>(undefined);
  const agentSlug =
    agentPick !== undefined
      ? agentPick
      : agents.some(a => a.slug === DEFAULT_AGENT_SLUG)
        ? DEFAULT_AGENT_SLUG
        : null;
  const selectedAgent = agents.find(a => a.slug === agentSlug) ?? null;

  // Model, thinking and speed for that agent; a model pin belongs to one agent's list.
  const modelAgentSlug = agentSlug ?? 'ask-ai';
  const [modelChoice, setModelChoice] = useState<ModelChoice>({
    model: null,
    thinkingLevel: null,
    fast: false,
  });
  const pinProvider = useComposerModels(modelAgentSlug).data?.pinProvider ?? 'litellm';
  const pickAgent = (slug: string | null): void => {
    if (slug === agentSlug) return;
    setAgentPick(slug);
    setModelChoice(c => ({ ...c, model: null }));
  };
  const agentControl: ComposerAgentControl = {
    agents,
    selectedSlug: agentSlug,
    isAuto: false,
    // Auto routes through the AI page's assistant, which the playground doesn't have.
    canAuto: false,
    onSelect: pickAgent,
    onSelectAuto: () => pickAgent(null),
  };

  // Where /design, /dashboard and /spec run, as in the AI page's "+" menu.
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>('remote');

  // The "+" menu, as on the AI page: search switches, knowledge, canvas, files, "/" and "@".
  const { data: aiConfig } = useQuery<AiConfig>({
    queryKey: ['xyne-ai-config'],
    queryFn: async () => (await apiInstance.get<AiConfig>('/xyne-ai/config')).data,
    staleTime: 5 * 60 * 1000,
  });
  const webSearchAccessible = aiConfig?.webSearchAccessible ?? false;
  const deepResearchAccessible = aiConfig?.deepResearchAccessible ?? false;
  const [webSearch, setWebSearch] = useState(false);
  const [deepResearch, setDeepResearch] = useState(false);
  const [createCanvas, setCreateCanvas] = useState(false);
  const [knowledge, setKnowledge] = useState<KnowledgeSelection>(NO_KNOWLEDGE);
  const files = useComposerAttachments();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewing, setPreviewing] = useState<File | null>(null);

  // Dictation into the text, as on the AI page.
  const voiceRef = useRef<VoiceInputHandle>(null);
  const [voice, setVoice] = useState({ isRecording: false, isTranscribing: false });

  // Send shows what the AI composer would put on the wire, instead of sending it.
  const editorRef = useRef<Editor | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [sent, setSent] = useState<AiRequestPreview | null>(null);
  const [lastSent, setLastSent] = useState<string | undefined>(undefined);
  const send = (): void => {
    const editor = editorRef.current;
    if (!editor) return;
    voiceRef.current?.abortForSend();
    const text = composerText(editor);
    if (!text) {
      editor.commands.focus();
      return;
    }
    setLastSent(text);
    setSent(
      buildAiRequestPreview({
        text,
        project,
        workspace,
        branch,
        runtimeMode,
        model: modelChoice.model,
        modelProvider: modelProviderFor(modelChoice.model, pinProvider),
        thinkingLevel: modelChoice.thinkingLevel,
        fast: modelChoice.fast,
        selections: selectionsRef.current,
        agentSlug,
        userTags: mentions.userTags,
        attachments: files.attachments,
        extras: {
          collections: knowledge.collections,
          folderScopes: knowledge.folders,
          fileScopes: knowledge.files,
          webSearchEnabled: webSearchAccessible && webSearch,
          deepResearchEnabled: deepResearchAccessible && deepResearch,
          createCanvasEnabled: createCanvas,
          sandboxMode,
        },
      }),
    );
    files.setAttachments([]);
    editor.commands.clearContent(true);
    editor.commands.focus();
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  const editorProps = {
    triggers: ['/', '@', '#'] as const,
    onReady: (editor: Editor): void => {
      editorRef.current = editor;
      setEditor(editor);
      slash.editorProps.onReady(editor);
      mentions.editorProps.onReady(editor);
    },
    onTriggerChange: (trigger: ActiveTrigger | null): void => {
      slash.editorProps.onTriggerChange(trigger);
      mentions.editorProps.onTriggerChange(trigger);
    },
    onDocChange: mentions.editorProps.onDocChange,
    onKeyDown: (event: KeyboardEvent): boolean => {
      // An open "/" or "@" list takes Enter first; otherwise Enter sends, Shift+Enter breaks the line.
      if (slash.editorProps.onKeyDown(event)) return true;
      if (mentions.editorProps.onKeyDown(event)) return true;
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendRef.current();
        return true;
      }
      return false;
    },
  };
  return (
    <div className='relative flex h-full flex-col justify-end bg-background px-4 pb-6 text-foreground'>
      {folderPicker.input}
      <input
        ref={fileInputRef}
        type='file'
        multiple
        className='hidden'
        aria-label='Upload files'
        onChange={e => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) void files.addFiles(picked);
          e.target.value = '';
        }}
      />
      {sent && (
        <section
          aria-label='Request preview'
          className='absolute inset-x-4 top-14 mx-auto flex max-h-[calc(100%-22rem)] max-w-[46rem] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-[0_2px_6px_-2px_rgba(0,0,0,0.06),0_12px_32px_-12px_rgba(0,0,0,0.10)]'
        >
          <header className='flex items-center justify-between gap-2 border-b border-border px-4 py-2.5'>
            <div className='min-w-0'>
              <h2 className='text-sm font-medium text-foreground'>
                What the AI composer would send
              </h2>
              <p className='text-xs text-muted-foreground'>
                The body useXyneAIStream posts for a new v2 chat. Nothing was sent.
              </p>
            </div>
            <button
              type='button'
              aria-label='Close preview'
              onClick={() => setSent(null)}
              className='grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground'
              data-track-category='ComposerPlayground'
              data-track-name='close-request-preview'
            >
              <MultipleCrossCancelDefault className='size-4' aria-hidden />
            </button>
          </header>
          <div className='min-h-0 overflow-auto px-4 py-3 [scrollbar-width:thin]'>
            <pre className='whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground'>
              {JSON.stringify(sent.request, null, 2)}
            </pre>
            <p className='mt-3 text-xs font-medium text-muted-foreground'>Not in the request yet</p>
            <pre className='whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-muted-foreground'>
              {JSON.stringify(sent.notSent, null, 2)}
            </pre>
          </div>
        </section>
      )}
      <div className='absolute right-3 top-3 flex items-center gap-1.5'>
        <div className='flex gap-0.5 rounded-full border border-border p-0.5 text-xs'>
          {(['muted', 'surface'] as const).map(tone => (
            <button
              key={tone}
              type='button'
              aria-pressed={lipTone === tone}
              onClick={() => setLipTone(tone)}
              className={cn(
                'rounded-full px-2.5 py-0.5 transition-colors',
                lipTone === tone
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
              data-track-category='ComposerPlayground'
              data-track-name={`lip-tone-${tone}`}
            >
              {tone === 'muted' ? 'Grey lip' : 'White lip'}
            </button>
          ))}
        </div>
        <button
          type='button'
          aria-pressed={exploded}
          onClick={() => setExploded(v => !v)}
          className={cn(
            'rounded-full border px-3 py-1 text-xs transition-colors',
            exploded
              ? 'border-foreground/30 text-foreground'
              : 'border-border text-muted-foreground hover:text-foreground',
          )}
          data-track-category='ComposerPlayground'
          data-track-name='toggle-layers'
        >
          Layers
        </button>
      </div>
      <div className='ocx-scene mx-auto w-full max-w-[46rem]'>
        <div className='ocx-stage' data-exploded={exploded}>
          <ComposerGlow active={voice.isRecording}>
            <ComposerShell
              lipTone={lipTone}
              header={
                files.attachments.length > 0 ? (
                  <ComposerAttachments
                    items={files.attachments}
                    onRemove={files.remove}
                    onPreview={setPreviewing}
                  />
                ) : null
              }
              // The "/" and "@" menus open in the lip. The @ picker stays mounted once
              // opened (its search survives), so the lip closes around it instead.
              lip={
                slash.menu || mentions.menu ? (
                  <>
                    {slash.menu}
                    {mentions.menu}
                  </>
                ) : null
              }
              lipOpen={Boolean(slash.menu) || mentions.open}
              below={
                <>
                  <ComposerFolderPicker
                    value={project}
                    projects={projects}
                    onSelect={selectProject}
                    onOpenFolder={folderPicker.pick}
                  />
                  <span
                    className='pointer-events-none mx-0.5 h-3.5 w-px select-none bg-border'
                    aria-hidden
                  />
                  <ComposerWorkspacePicker
                    value={workspace}
                    onChange={setWorkspace}
                    projectPath={project?.path ?? null}
                  />
                  <span className='ms-auto' />
                  <ComposerBranchPicker
                    value={branch}
                    refs={refs}
                    onChange={setBranchPick}
                    onCreate={name => {
                      setCreated(prev => [{ name }, ...prev]);
                      setBranchPick(name);
                    }}
                    showStartFromRemote={workspace === 'worktree'}
                    startFromRemote={startFromRemote}
                    onStartFromRemoteChange={setStartFromRemote}
                    status={!live || git.status === 'idle' ? 'ready' : git.status}
                    onRetry={git.reload}
                  />
                </>
              }
              footerStart={
                <>
                  <PlusMenu
                    trigger={<ComposerAttachButton />}
                    plus={{
                      onAttachFiles: () => fileInputRef.current?.click(),
                      knowledge: { ...knowledge, agent: selectedAgent, onChange: setKnowledge },
                      createCanvasEnabled: createCanvas,
                      onCreateCanvasToggle: () => setCreateCanvas(v => !v),
                      webSearchEnabled: webSearchAccessible && webSearch,
                      webSearchAccessible,
                      onWebSearchToggle: () => {
                        if (webSearchAccessible) setWebSearch(v => !v);
                      },
                      deepResearchEnabled: deepResearchAccessible && deepResearch,
                      deepResearchAccessible,
                      onDeepResearchToggle: () => {
                        if (deepResearchAccessible) setDeepResearch(v => !v);
                      },
                      // The AI page shows this only when a local CLI is set up (the desktop
                      // app); the playground always shows it.
                      extra: (
                        <PlusMenuChoice
                          icon={
                            <Cube
                              className='size-[18px] shrink-0 text-muted-foreground'
                              aria-hidden
                            />
                          }
                          label='Sandbox'
                          value={sandboxMode}
                          options={SANDBOX_MODE_OPTIONS.map(o => ({
                            value: o.value,
                            label: o.shortLabel,
                            description: o.description,
                          }))}
                          onChange={setSandboxMode}
                          trackName='SELECT_SANDBOX_MODE'
                        />
                      ),
                    }}
                    collections={
                      <CollectionsSubmenu
                        knowledge={{ ...knowledge, agent: selectedAgent, onChange: setKnowledge }}
                      />
                    }
                    agents={<AgentsSubmenu agent={agentControl} />}
                    onTrigger={char => {
                      if (editorRef.current) openComposerTrigger(editorRef.current, char);
                    }}
                    returnFocus={() => editorRef.current?.commands.focus()}
                  />
                  <AgentPicker
                    agent={agentControl}
                    returnFocus={() => editorRef.current?.commands.focus()}
                  />
                  <ComposerPermissionPicker
                    value={runtimeMode}
                    options={runtimeModeOptions}
                    onChange={setRuntimeModePick}
                    isDefault={runtimeMode === DEFAULT_RUNTIME_MODE}
                  />
                </>
              }
              footerEnd={
                <>
                  <ComposerModelPicker
                    agentSlug={modelAgentSlug}
                    value={modelChoice}
                    onChange={setModelChoice}
                  />
                  <ComposerMicButton
                    recording={voice.isRecording}
                    transcribing={voice.isTranscribing}
                    onClick={() => voiceRef.current?.toggle()}
                  />
                  <ComposerSendButton
                    hasContent={!isEmpty}
                    onClick={send}
                    // Not wired yet: the slot only shows where voice mode will open.
                    onVoiceMode={() => toast('Voice mode isn’t wired up in the playground yet')}
                  />
                </>
              }
            >
              <div className='relative'>
                <ComposerEditor
                  autoFocus
                  onEmptyChange={setIsEmpty}
                  onFilesPasted={picked => void files.addFiles(picked)}
                  {...(lastSent ? { lastUserMessage: lastSent } : {})}
                  className={cn(voice.isRecording && isEmpty && 'invisible')}
                  {...editorProps}
                />
                {voice.isRecording && isEmpty && (
                  <div className='pointer-events-none absolute inset-x-0 top-0 flex h-6 select-none items-center gap-3'>
                    <div className='flex items-end gap-[3px]' style={{ height: 16 }}>
                      {[0, 120, 60, 180, 90].map((delay, i) => (
                        <div
                          key={delay}
                          className='voice-wave-bar bg-muted-foreground!'
                          style={{ height: [9, 16, 12, 16, 9][i], animationDelay: `${delay}ms` }}
                        />
                      ))}
                    </div>
                    <span className='text-sm text-muted-foreground'>Listening…</span>
                  </div>
                )}
              </div>
            </ComposerShell>
          </ComposerGlow>
          <VoiceInput ref={voiceRef} editor={editor} headless onStateChange={setVoice} />
          {previewing && (
            <MediaViewer file={previewing} isOpen onClose={() => setPreviewing(null)} />
          )}
        </div>
      </div>
    </div>
  );
}
