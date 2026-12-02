import { aiSendButtonTrackingMetadata } from '../../services/Analytics/xyneAiTracking';
import {
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  forwardRef,
  useImperativeHandle,
  type ChangeEvent,
  type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';
import { Lock, MousePointerClick, Sparkles, TextQuote, Box } from 'lucide-react';
import { toast } from 'sonner';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { commandsForSurface } from '@xyne/shared/commands';
import { fetchClawAgentModels, warmClawAgent } from '../../services/clawAgentModelsService';
import { useVoiceHost } from '../Voice/voiceSession';
import { VoiceStage } from '../Voice/VoiceStage';
import type { StreamState } from '../../services/XyneAI';
import { detectStudioIntent } from './voice/studioIntent';
import { apiInstance } from '../../services/clients/apiClient';
import {
  attachedContextToSelections,
  type ContextSelections,
  type AttachedContextItem,
  type SelectedLocalFolder,
} from '../Chat/XyneAISidebar/components/ContextPickerPanel';
import type { Message, UserTag } from '../Chat/XyneAISidebar/utils/XyneAITypes';
import { EMPTY_COMPOSER_CONTEXT, type ComposerContext } from './composerContext';
import { SANDBOX_MODE_OPTIONS, useSandboxMode } from './SandboxModeSwitch';
import { useDesignStudio } from './Workspace/design/designStudioContext';
import { usePageSelection } from './Workspace/pageSelectionContext';
import { fetchAccessibleClawAgents } from '../../services/clawAgentListService';
import {
  rememberNoAgentChoice,
  useDefaultAgent,
  useSelectedAgent,
} from '../../hooks/useSelectedAgent';
import { useAskAIAuto } from '../../hooks/useAskAIAuto';
import {
  readFastModePreference,
  writeFastModePreference,
} from '../../services/XyneAI/fastModePreference';
import { useChatProvider } from '../../hooks/useChatProvider';
import { useUserPreference } from '../../machines/userPreferencesMachine';
import { useRoutedSubmit, type AssistantRouting } from '../Assistant/useRoutedSubmit';
import { buddy } from '../Assistant/buddy';
import { tryBuddy } from '../Assistant/buddy/tryBuddy';
import { AIComposerBox } from './AIComposerBox';
import {
  ComposerBranchPicker,
  ComposerFolderPicker,
  ComposerWorkspacePicker,
  ComposerWorktreeMenu,
  type ComposerWorktreeStatus,
  type ComposerWorkspaceMode,
  hasLocalGit,
  harnessLabel,
  useAttachedFolders,
  useGitBranches,
  useLocalFolderPicker,
  type ComposerProject,
  ComposerPermissionPicker,
  DEFAULT_RUNTIME_MODE,
  RUNTIME_MODES,
  type RuntimeMode,
} from '../UnifiedComposer';
import { PLAN_BUILD_MESSAGE } from '../UnifiedComposer/ComposerPlanMode';
import {
  useComposerAttachments,
  type ComposerFileAttachment,
} from '../Composer/useComposerAttachments';
import type {
  ComposerHandle,
  ComposerTrayItem,
  ContextRef,
  PickedContext,
  ThinkingLevel,
} from '../Composer/Composer.types';
import { addPicked, pickedRefsOf, removePicked } from '../Composer/Composer.utils';
import {
  PlusMenuChoice,
  knowledgeTrayItems,
  selectionTrayItems,
} from '../Composer/ComposerControls';

export type AIComposerAttachment = ComposerFileAttachment;

export interface AIComposerHandle {
  addFiles: (files: File[]) => void;
  clearContent: () => void;
  focus: () => void;
  setPrompt: (value: string) => void;
  /** Submit `text` as its own turn, carrying the composer's current context
   *  (agent, model, toggles) but not its draft or attachments — those stay
   *  put. False when refused because a reply is still streaming. */
  submitPrompt: (text: string) => boolean;
  /** REPLACE the composer's editable context with these items (empty clears it).
   *  Used on chat switch to carry the opened conversation's last-turn context
   *  into the composer. */
  setContext: (items: AttachedContextItem[]) => void;
}

interface QueuedMessage {
  text: string;
  attachments: AIComposerAttachment[];
  context: ComposerContext;
  trigger: 'button' | 'enter';
}

interface AIComposerProps {
  autoFocus?: boolean;
  onSubmit?: (
    text: string,
    attachments?: AIComposerAttachment[],
    context?: ComposerContext,
    /** Which affordance sent it — the button already has its own click row. */
    trigger?: 'button' | 'enter' | 'programmatic',
  ) => void;
  placeholder?: string;
  hideDisclaimer?: boolean;
  pending?: boolean;
  onStop?: () => void;
  assistant?: AssistantRouting | undefined;
  /** Fires when the user picks a different agent, so the parent can open a
   *  fresh chat for that agent. The current composer context is passed along so
   *  the parent can preserve the user's selections (channels, KB, web search,
   *  …) across the agent switch — but never the model pin, which belongs to
   *  the previous agent's model list. */
  onAgentChange?: ((slug: string | null, context: ComposerContext) => void) | undefined;
  showAgentSelector?: boolean;
  /** Seeds the extra context/toggles (web search, deep research, collections,
   *  etc.) — used for the landing → chat handoff so the chat composer starts
   *  with whatever the user selected on the landing page. */
  initialExtras?: ComposerContext | undefined;
  /** Fires whenever the composer's context/toggles change. The parent tracks
   *  the latest snapshot so selections survive switching to a recent chat,
   *  matching XyneAISidebar (where composer state lives in the parent). */
  onContextChange?: ((context: ComposerContext) => void) | undefined;
  voiceStageHost: HTMLElement | null;
  /** The chat voice mode is in, shown as its transcript; without it, only what is said there. */
  voiceMessages?: readonly Message[] | undefined;
  voiceChatTitle?: string | undefined;
  lastUserMessage?: string | undefined;
}

interface XyneAIConfigResponse {
  webSearchAccessible: boolean;
  deepResearchAccessible: boolean;
  v2Enabled?: boolean;
}

const startedOnAIPage = (state: StreamState): boolean => state.startedOnAIPage === true;

/**
 * The /ai page composer: {@link AIComposerBox} (the unified shell) plus the state the AI
 * screen owns — its context, toggles, attachments, model pin, design-studio
 * hand-offs and voice mode.
 */
export const AIComposer = forwardRef<AIComposerHandle, AIComposerProps>(function AIComposer(
  {
    autoFocus,
    onSubmit,
    placeholder,
    pending = false,
    onStop,
    assistant,
    hideDisclaimer,
    onAgentChange,
    showAgentSelector = true,
    initialExtras,
    onContextChange,
    voiceStageHost,
    voiceMessages,
    voiceChatTitle,
    lastUserMessage,
  },
  ref,
): ReactElement {
  const seed = initialExtras ?? EMPTY_COMPOSER_CONTEXT;
  const [value, setValue] = useState('');
  // The walk is awaited, so it must compare against the latest input, not the render that started it.
  const valueRef = useRef(value);
  valueRef.current = value;
  const {
    attachments,
    setAttachments,
    addFiles: handleFilesAdded,
    remove: removeAttachment,
  } = useComposerAttachments();
  const [buddyWorking, setBuddyWorking] = useState(false);
  const [selections, setSelections] = useState<ContextSelections>(() => ({
    channels: seed.channels,
    tickets: seed.tickets,
    canvases: seed.canvases,
    transcripts: seed.transcripts,
    recordings: seed.recordings,
    messages: seed.messages,
    people: seed.people,
    sharedFiles: seed.sharedFiles,
    apps: seed.apps,
    localFolders: seed.localFolders,
  }));
  const [userTags, setUserTags] = useState<Record<string, UserTag>>({});
  const [collections, setCollections] = useState(() => seed.collections);
  const [fileScopes, setFileScopes] = useState(() => seed.fileScopes);
  const [folderScopes, setFolderScopes] = useState(() => seed.folderScopes);
  const [webSearchEnabled, setWebSearchEnabled] = useState(() => seed.webSearchEnabled);
  const [deepResearchEnabled, setDeepResearchEnabled] = useState(() => seed.deepResearchEnabled);
  const [createCanvasEnabled, setCreateCanvasEnabled] = useState(() => seed.createCanvasEnabled);
  const [voiceMode, setVoiceMode] = useState(() => seed.voiceMode);
  const [voiceStudioMode, setVoiceStudioMode] = useState<string | null>(() => seed.voiceStudioMode);
  // Per-run model pin + thinking level. The list is the selected agent's
  // models; null = Auto, the model configured on the agent. Both reset when
  // the agent changes — one agent's pick may not exist on another's list.
  const [selectedModel, setSelectedModel] = useState<string | null>(() => seed.model);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel | null>(
    () => seed.thinkingLevel,
  );
  const [dismissedStudioIntent, setDismissedStudioIntent] = useState<string | null>(null);
  const [sandboxMode, setSandboxMode] = useSandboxMode();
  const [permissionMode, setPermissionMode] = useState<RuntimeMode>(
    () => seed.permissionMode ?? DEFAULT_RUNTIME_MODE,
  );
  const [planMode, setPlanMode] = useState(() => seed.planMode);
  const [planAwaitingApproval, setPlanAwaitingApproval] = useState(false);
  const composerRef = useRef<ComposerHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Picks can land faster than a render (two quick @ picks), so caps are
  // checked against the latest selections, not the rendered ones.
  const selectionsRef = useRef(selections);
  selectionsRef.current = selections;
  const designStudio = useDesignStudio();
  const designMode = designStudio?.designMode ?? null;
  const pendingSelection = designStudio?.pendingSelection ?? null;
  const pageSelection = usePageSelection();
  const pageSelectionValue = pageSelection?.selection ?? null;

  const { selectedAgentSlug, setSelectedAgentSlug } = useSelectedAgent();
  const { isAuto, setAuto } = useAskAIAuto();
  const isAutoOn = isAuto && assistant !== undefined && selectedAgentSlug === null;
  // Beta: Auto acts on screen only once turned on in Preferences → Developer.
  const screenActions = useUserPreference('screenActionsEnabled');
  const { data: agents = [] } = useQuery({
    queryKey: ['accessible-claw-agents'],
    queryFn: fetchAccessibleClawAgents,
    staleTime: 5 * 60 * 1000,
  });
  useDefaultAgent(agents);
  const selectedAgent = useMemo(
    () => agents.find(a => a.slug === selectedAgentSlug) ?? null,
    [agents, selectedAgentSlug],
  );
  // Locked, not a toggle: an instant agent always runs instant, server-side.
  const instant = selectedAgent?.instantAgent === true;

  const modelAgentSlug = selectedAgentSlug ?? 'ask-ai';
  const [fastMode, setFastMode] = useState(
    () => seed.fast || readFastModePreference(modelAgentSlug),
  );
  const fastModeAgentSlug = useRef(modelAgentSlug);
  useEffect(() => {
    if (fastModeAgentSlug.current === modelAgentSlug) return;
    fastModeAgentSlug.current = modelAgentSlug;
    setFastMode(readFastModePreference(modelAgentSlug));
  }, [modelAgentSlug]);
  const effectiveFastMode = fastMode && !instant;
  const toggleFastMode = (): void => {
    const next = !fastMode;
    setFastMode(next);
    writeFastModePreference(modelAgentSlug, next);
  };
  const {
    data: agentModelsData,
    isPlaceholderData: modelsArePreviousAgent,
    isLoading: modelsLoading,
  } = useQuery({
    queryKey: ['claw-agent-models', modelAgentSlug],
    queryFn: () => fetchClawAgentModels(modelAgentSlug),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
  // Reset the pin/thinking picks when the AGENT changes — but not on mount,
  // where they may be seeded from initialExtras (landing → chat handoff).
  useEffect(() => {
    warmClawAgent(modelAgentSlug);
  }, [modelAgentSlug]);
  const chatProvider = useChatProvider(modelAgentSlug, pending);
  const prevModelAgentSlug = useRef(modelAgentSlug);
  useEffect(() => {
    if (prevModelAgentSlug.current === modelAgentSlug) return;
    if (modelsArePreviousAgent) return;
    prevModelAgentSlug.current = modelAgentSlug;
    setSelectedModel(null);
    setThinkingLevel(null);
  }, [modelAgentSlug, modelsArePreviousAgent]);
  // A seeded pin the agent can't serve is dropped once its list is known.
  useEffect(() => {
    if (!agentModelsData || modelsArePreviousAgent || selectedModel === null) return;
    if (!agentModelsData.models.some(m => m.id === selectedModel)) setSelectedModel(null);
  }, [agentModelsData, modelsArePreviousAgent, selectedModel]);

  const effectiveModel = modelsArePreviousAgent ? null : selectedModel;
  const effectiveThinkingLevel = modelsArePreviousAgent ? null : thinkingLevel;

  const folderAccess = hasLocalGit();
  const localFolder = selections.localFolders[0] ?? null;
  const projectFolderName = folderAccess ? (localFolder?.name ?? null) : null;
  const projectFolderPath = folderAccess ? (localFolder?.path ?? null) : null;
  const projectFolder = useMemo(
    () =>
      projectFolderName && projectFolderPath
        ? { name: projectFolderName, path: projectFolderPath }
        : null,
    [projectFolderName, projectFolderPath],
  );
  const attachedFolders = useAttachedFolders();
  const folderGit = useGitBranches(localFolder?.path ?? null);
  const folderBranch = folderGit.current ?? localFolder?.branch ?? null;
  const reloadGit = folderGit.reload;
  const localModels = useMemo(
    () =>
      modelsArePreviousAgent
        ? []
        : (agentModelsData?.models ?? []).filter(m => m.provider === 'local-harness'),
    [agentModelsData, modelsArePreviousAgent],
  );
  const localModelId =
    agentModelsData?.recommendedId ??
    localModels.find(m => !m.harnessModel)?.id ??
    localModels[0]?.id ??
    null;
  const pickedLocalModel = localModels.find(m => m.id === effectiveModel) ?? null;
  const folderRunsOn =
    localFolder && pickedLocalModel?.harness ? harnessLabel(pickedLocalModel.harness) : null;
  const folderDevice = pickedLocalModel?.deviceName ?? null;
  const [folderDetached, setFolderDetached] = useState(() => seed.localFolderDetached);
  const setLocalFolder = useCallback((project: ComposerProject | null): void => {
    if (project) setFolderDetached(false);
    setSelections(prev => ({
      ...prev,
      localFolders: project
        ? [
            {
              path: project.path,
              name: project.name,
              ...(project.branch ? { branch: project.branch } : {}),
            },
          ]
        : [],
    }));
  }, []);
  const folderPicker = useLocalFolderPicker(setLocalFolder);
  const worktreeMode = localFolder?.workspaceMode === 'worktree';
  const updateLocalFolder = useCallback(
    (patch: {
      [K in Exclude<keyof SelectedLocalFolder, 'path' | 'name'>]?:
        | SelectedLocalFolder[K]
        | undefined;
    }): void => {
      setSelections(prev => {
        const folder = prev.localFolders[0];
        if (!folder) return prev;
        const next: SelectedLocalFolder = { ...folder };
        for (const [key, value] of Object.entries(patch) as Array<
          [keyof typeof patch, (typeof patch)[keyof typeof patch]]
        >) {
          if (value === undefined || value === false) delete next[key];
          else Object.assign(next, { [key]: value });
        }
        return { ...prev, localFolders: [next] };
      });
    },
    [],
  );
  const [lockedWorktreeBranch, setLockedWorktreeBranch] = useState<string | null>(null);
  const seededFolder = seed.localFolders[0];
  const seededWorktreeBranch =
    seededFolder?.workspaceMode === 'worktree' ? (seededFolder.worktreeBranch ?? null) : null;
  useEffect(() => {
    if (lastUserMessage && seededWorktreeBranch) {
      setLockedWorktreeBranch(prev => prev ?? seededWorktreeBranch);
    }
  }, [lastUserMessage, seededWorktreeBranch]);
  const setWorkspaceMode = useCallback(
    (mode: ComposerWorkspaceMode): void => {
      updateLocalFolder(
        mode === 'worktree'
          ? {
              workspaceMode: 'worktree',
              worktreeBranch:
                localFolder?.worktreeBranch ??
                lockedWorktreeBranch ??
                `xyne/${crypto.randomUUID().slice(0, 8)}`,
            }
          : { workspaceMode: undefined },
      );
    },
    [updateLocalFolder, localFolder?.worktreeBranch, lockedWorktreeBranch],
  );
  const worktreeLocked =
    worktreeMode &&
    lockedWorktreeBranch !== null &&
    lockedWorktreeBranch === localFolder?.worktreeBranch;
  const explainWorktreeLock = useCallback((): void => {
    toast.error(
      `This chat already works on ${lockedWorktreeBranch ?? 'its own branch'}. Start a new chat for another branch.`,
      { duration: 5000 },
    );
  }, [lockedWorktreeBranch]);
  const fetchedFolderRef = useRef<string | null>(null);
  useEffect(() => {
    const path = localFolder?.path;
    const fetchRemotes = window.electronAPI?.localHarness?.fetchRemotes;
    if (!path || !fetchRemotes || fetchedFolderRef.current === path) return;
    fetchedFolderRef.current = path;
    void fetchRemotes(path)
      .then(fetched => {
        if (fetched) reloadGit();
      })
      .catch(() => undefined);
  }, [localFolder?.path, reloadGit]);
  const [worktreeStatus, setWorktreeStatus] = useState<ComposerWorktreeStatus | null>(null);
  const [worktreeBusy, setWorktreeBusy] = useState(false);
  const worktreeFolderPath = localFolder?.path ?? null;
  const worktreeBranchName = localFolder?.worktreeBranch ?? null;
  const openPullRequest = useCallback((url: string): void => {
    if (!/^https:\/\/[^\s]+$/.test(url)) return;
    if (window.electronAPI?.openExternal) void window.electronAPI.openExternal(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  }, []);
  const runWorktreeAction = useCallback(
    async (action: 'status' | 'commit' | 'discard' | 'remove' | 'push'): Promise<void> => {
      const api = window.electronAPI?.localHarness?.worktreeAction;
      if (!api || !worktreeFolderPath || !worktreeBranchName) return;
      if (
        action === 'discard' &&
        !window.confirm('Discard every uncommitted change in this worktree? This can’t be undone.')
      )
        return;
      if (
        action === 'remove' &&
        !window.confirm('Delete this chat’s worktree folder? Its branch stays.')
      )
        return;
      if (action !== 'status') setWorktreeBusy(true);
      try {
        const result = await api(
          worktreeFolderPath,
          worktreeBranchName,
          action,
          'Changes from a Xyne chat',
        );
        if (!result) {
          toast.error('This folder is not attached on this device.');
        } else if (!result.ok) {
          if (action === 'status') setWorktreeStatus(null);
          toast.error(result.message, { duration: 5000 });
        } else {
          setWorktreeStatus({
            changedFiles: result.changedFiles,
            commits: result.commits,
            ...(result.pullRequestUrl ? { pullRequestUrl: result.pullRequestUrl } : {}),
          });
          if (action === 'commit') toast.success(`Committed on ${worktreeBranchName}`);
          if (action === 'push') {
            toast.success(`Pushed ${worktreeBranchName}`);
            if (result.pullRequestUrl) openPullRequest(result.pullRequestUrl);
          }
          if (action === 'discard') toast.success('Changes discarded');
          if (action === 'remove') toast.success('Worktree deleted; the branch is kept');
        }
      } catch {
        toast.error('That didn’t work. Try again.');
      } finally {
        setWorktreeBusy(false);
      }
    },
    [worktreeFolderPath, worktreeBranchName, openPullRequest],
  );
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const localFolderPathForSwitch = localFolder?.path ?? null;
  const reloadFolderGit = folderGit.reload;
  const switchFolderBranch = useCallback(
    async (branch: string, create = false): Promise<void> => {
      const switchBranch = window.electronAPI?.localHarness?.switchBranch;
      if (!switchBranch || !localFolderPathForSwitch) return;
      if (pending) {
        toast.error('Wait for the reply to finish before switching branches.');
        return;
      }
      setSwitchingBranch(true);
      try {
        const result = await switchBranch(
          localFolderPathForSwitch,
          branch,
          create ? { create: true } : {},
        );
        if (!result) toast.error('This folder is not attached on this device. Pick it again.');
        else if (!result.ok) toast.error(result.message, { duration: 5000 });
        else toast.success(`Switched to ${result.current}`);
      } catch {
        toast.error('Couldn’t switch branches.');
      } finally {
        setSwitchingBranch(false);
        reloadFolderGit();
      }
    },
    [localFolderPathForSwitch, pending, reloadFolderGit],
  );
  const currentBranch = folderGit.current;
  useEffect(() => {
    if (!currentBranch) return;
    setSelections(prev => {
      const folder = prev.localFolders[0];
      if (!folder || folder.branch === currentBranch) return prev;
      return { ...prev, localFolders: [{ ...folder, branch: currentBranch }] };
    });
  }, [currentBranch]);
  const modelBeforeFolder = useRef<string | null | undefined>(undefined);
  const localFolderPath = localFolder?.path ?? null;
  useEffect(() => {
    if (modelsArePreviousAgent || !agentModelsData) return;
    const runsLocal = effectiveModel?.startsWith('local-harness:') ?? false;
    if (localFolderPath && !runsLocal && localModelId) {
      modelBeforeFolder.current = effectiveModel;
      setSelectedModel(localModelId);
    } else if (!localFolderPath && modelBeforeFolder.current !== undefined) {
      const previous = modelBeforeFolder.current;
      modelBeforeFolder.current = undefined;
      setSelectedModel(previous);
    }
  }, [localFolderPath, effectiveModel, localModelId, agentModelsData, modelsArePreviousAgent]);

  const { data: configData } = useQuery<XyneAIConfigResponse>({
    queryKey: ['xyne-ai-config'],
    queryFn: async (): Promise<XyneAIConfigResponse> => {
      const response = await apiInstance.get<XyneAIConfigResponse>('/xyne-ai/config');
      return response.data;
    },
    staleTime: 5 * 60 * 1000,
  });
  const webSearchAccessible = configData?.webSearchAccessible ?? false;
  const deepResearchAccessible = configData?.deepResearchAccessible ?? false;
  const modelPinProvider = agentModelsData?.pinProvider ?? 'litellm';

  const buildContext = useCallback(
    (): ComposerContext => ({
      channels: selections.channels,
      tickets: selections.tickets,
      canvases: selections.canvases,
      transcripts: selections.transcripts,
      recordings: selections.recordings,
      messages: selections.messages ?? [],
      people: selections.people ?? [],
      sharedFiles: selections.sharedFiles ?? [],
      apps: selections.apps ?? [],
      userTags,
      localFolders: selections.localFolders,
      collections,
      fileScopes,
      folderScopes,
      research: null,
      webSearchEnabled: webSearchAccessible ? webSearchEnabled : false,
      deepResearchEnabled: deepResearchAccessible ? deepResearchEnabled : false,
      createCanvasEnabled,
      voiceMode,
      voiceStudioMode,
      instant,
      model: effectiveModel,
      modelProvider: !effectiveModel
        ? null
        : effectiveModel.startsWith('local-harness:')
          ? 'local-harness'
          : modelPinProvider,
      thinkingLevel: effectiveThinkingLevel,
      fast: effectiveFastMode,
      sandboxMode,
      permissionMode: selections.localFolders.length > 0 ? permissionMode : null,
      planMode: selections.localFolders.length > 0 && planMode,
      localFolderDetached: folderDetached && selections.localFolders.length === 0,
    }),
    [
      selections,
      userTags,
      collections,
      fileScopes,
      folderScopes,
      webSearchEnabled,
      deepResearchEnabled,
      createCanvasEnabled,
      voiceMode,
      voiceStudioMode,
      instant,
      effectiveModel,
      sandboxMode,
      permissionMode,
      planMode,
      folderDetached,
      modelPinProvider,
      effectiveThinkingLevel,
      effectiveFastMode,
      webSearchAccessible,
      deepResearchAccessible,
    ],
  );

  // Report the latest context up to the parent (via a ref so an inline
  // onContextChange doesn't refire this every render). Lets AIScreen preserve
  // the user's selections when switching to a recent chat.
  const onContextChangeRef = useRef(onContextChange);
  useEffect(() => {
    onContextChangeRef.current = onContextChange;
  });
  useEffect(() => {
    onContextChangeRef.current?.(buildContext());
  }, [buildContext]);

  /** Context handed to a fresh chat for another agent — without this agent's model pin. */
  const contextForAgentSwitch = (): ComposerContext => ({
    ...buildContext(),
    model: null,
    modelProvider: null,
    thinkingLevel: null,
    fast: false,
  });

  // ── Studio intent ("make a deck…" → /design) ──────────────────────────────
  const studioSuggestion = useMemo(() => detectStudioIntent(value), [value]);
  const showStudioSuggestion =
    !!studioSuggestion &&
    dismissedStudioIntent !== studioSuggestion.name &&
    !(designMode?.active && studioSuggestion.name === 'design');
  const activeStudioMode = showStudioSuggestion ? studioSuggestion : null;
  const applyStudioMode = useCallback(
    (text: string): string => {
      if (!activeStudioMode) return text;
      if (text.trimStart().startsWith('/')) return text;
      return `/${activeStudioMode.name} ${text.trim()}`;
    },
    [activeStudioMode],
  );

  /** Context in the tray belongs to the message it went out with — the sent
   *  message keeps its own copy. Only the local folder (where the agent works)
   *  and the search/canvas toggles stay for the chat. */
  const clearPicked = useCallback((): void => {
    const next: ContextSelections = {
      ...selectionsRef.current,
      channels: [],
      tickets: [],
      canvases: [],
      transcripts: [],
      recordings: [],
      messages: [],
      people: [],
      sharedFiles: [],
      apps: [],
    };
    selectionsRef.current = next;
    setSelections(next);
    setUserTags({});
    setCollections([]);
    setFileScopes([]);
    setFolderScopes([]);
  }, []);

  const [queued, setQueued] = useState<QueuedMessage | null>(null);

  function queue(trigger: 'button' | 'enter'): void {
    const text = applyStudioMode(value.trim());
    const context = buildContext();
    const files = [...attachments];
    setQueued(prev =>
      prev
        ? {
            text: `${prev.text}\n\n${text}`,
            attachments: [...prev.attachments, ...files],
            context,
            trigger,
          }
        : { text, attachments: files, context, trigger },
    );
    setValue('');
    setAttachments([]);
    setDismissedStudioIntent(null);
    clearPicked();
  }

  useEffect(() => {
    if (pending || buddyWorking || !queued) return;
    setQueued(null);
    onSubmit?.(
      queued.text,
      queued.attachments.length > 0 ? queued.attachments : undefined,
      queued.context,
      queued.trigger,
    );
    const queuedFolder = queued.context.localFolders[0];
    const queuedBranch =
      queuedFolder?.workspaceMode === 'worktree' ? (queuedFolder.worktreeBranch ?? null) : null;
    if (queuedBranch) setLockedWorktreeBranch(prev => prev ?? queuedBranch);
  }, [pending, buddyWorking, queued, onSubmit]);

  const lastAskedRef = useRef(lastUserMessage);
  useEffect(() => {
    if (lastAskedRef.current === lastUserMessage) return;
    lastAskedRef.current = lastUserMessage;
    setPlanAwaitingApproval(Boolean(lastUserMessage) && planMode && localFolder !== null);
  }, [lastUserMessage, planMode, localFolder]);

  const buildPlan = (): void => {
    if (pending || buddyWorking) return;
    setPlanMode(false);
    setPlanAwaitingApproval(false);
    onSubmit?.(PLAN_BUILD_MESSAGE, undefined, { ...buildContext(), planMode: false }, 'button');
    const sentWorktreeBranch = worktreeMode ? (localFolder?.worktreeBranch ?? null) : null;
    if (sentWorktreeBranch) setLockedWorktreeBranch(prev => prev ?? sentWorktreeBranch);
  };

  const removeQueued = (): void => {
    if (!queued) return;
    const restored = queued;
    setQueued(null);
    setValue(prev => (prev.trim() ? prev : restored.text));
    setAttachments(prev => [...restored.attachments, ...prev]);
    composerRef.current?.focus();
  };

  function send(trigger: 'button' | 'enter'): void {
    onSubmit?.(
      applyStudioMode(value.trim()),
      attachments.length > 0 ? attachments : undefined,
      buildContext(),
      trigger,
    );
    const sentWorktreeBranch = worktreeMode ? (localFolder?.worktreeBranch ?? null) : null;
    if (sentWorktreeBranch) setLockedWorktreeBranch(prev => prev ?? sentWorktreeBranch);
    setValue('');
    setAttachments([]);
    setDismissedStudioIntent(null);
    clearPicked();
  }

  const routedSubmit = useRoutedSubmit<'button' | 'enter'>({
    assistant,
    value,
    clear: () => setValue(''),
    submit: send,
  });

  async function askBuddy(text: string, trigger: 'button' | 'enter'): Promise<void> {
    setBuddyWorking(true);
    try {
      const outcome = await tryBuddy(text);
      // An edit made during the walk is the user's, so it is neither cleared nor sent.
      if (valueRef.current.trim() !== text) return;
      if (outcome === 'done') setValue('');
      else if (outcome === 'missed' && !routedSubmit.route(trigger)) send(trigger);
    } finally {
      setBuddyWorking(false);
    }
  }

  function submit(trigger: 'button' | 'enter'): void {
    if (buddyWorking) return;
    const trimmed = value.trim();
    if (!trimmed) return;
    if (pending) {
      queue(trigger);
      return;
    }
    // An explicit command is never re-routed by Auto.
    const isRoutable =
      isAutoOn &&
      attachments.length === 0 &&
      !trimmed.startsWith('/') &&
      applyStudioMode(trimmed) === trimmed;
    if (isRoutable && screenActions) void askBuddy(trimmed, trigger);
    else if (!isRoutable || !routedSubmit.route(trigger)) send(trigger);
  }

  const handleStop = (): void => {
    if (buddyWorking) {
      buddy.cancel();
      return;
    }
    if (routedSubmit.stop()) return;
    onStop?.();
  };

  // Voice bypasses routedSubmit, so its routing is cancelled directly.
  const handleVoiceStop = (): void => {
    buddy.cancel();
    assistant?.cancel();
    handleStop();
  };

  useImperativeHandle(
    ref,
    () => ({
      addFiles: (files: File[]): void => {
        if (files.length > 0) void handleFilesAdded(files);
      },
      clearContent: (): void => {
        setValue('');
        setAttachments([]);
      },
      focus: (): void => composerRef.current?.focus(),
      setPrompt: (nextValue: string): void => {
        setValue(nextValue);
        window.setTimeout(() => composerRef.current?.focus(), 0);
      },
      submitPrompt: (text: string): boolean => {
        if (pending) return false;
        const trimmed = text.trim();
        if (!trimmed) return false;
        onSubmit?.(trimmed, undefined, buildContext(), 'programmatic');
        return true;
      },
      setContext: (items: AttachedContextItem[]): void => {
        const next = attachedContextToSelections(items);
        setSelections({
          channels: next.channels,
          tickets: next.tickets,
          canvases: next.canvases,
          transcripts: next.transcripts,
          recordings: next.recordings,
          messages: next.messages ?? [],
          people: next.people ?? [],
          sharedFiles: next.sharedFiles ?? [],
          apps: next.apps ?? [],
          localFolders: next.localFolders,
        });
        const restoredFolder = next.localFolders[0];
        setLockedWorktreeBranch(
          restoredFolder?.workspaceMode === 'worktree'
            ? (restoredFolder.worktreeBranch ?? null)
            : null,
        );
        setCollections(next.collections);
        setFileScopes(next.fileScopes);
        setFolderScopes(next.folderScopes);
      },
    }),
    [handleFilesAdded, setAttachments, pending, onSubmit, buildContext],
  );

  // ── Voice mode ─────────────────────────────────────────────────────────────
  const submitTranscript = useCallback(
    (text: string): void => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const intent = detectStudioIntent(trimmed);
      const studioLabel = intent?.label ?? null;
      setVoiceStudioMode(studioLabel);
      const task = intent ? `/${intent.name} ${trimmed}` : trimmed;
      onSubmit?.(task, undefined, {
        ...buildContext(),
        voiceMode: true,
        voiceStudioMode: studioLabel,
      });
      clearPicked();
    },
    [onSubmit, buildContext, clearPicked],
  );
  const answerTranscript = useMemo(
    () =>
      isAutoOn && assistant
        ? async (text: string): Promise<string | null> => {
            if (detectStudioIntent(text)) return null;
            // '' means Buddy was stopped, so the action cards are not asked.
            const walked = screenActions ? await buddy.answer(text) : null;
            return walked ?? assistant.answer(text);
          }
        : undefined,
    [isAutoOn, assistant, screenActions],
  );
  useVoiceHost(voiceMode, {
    submit: submitTranscript,
    ownsStream: startedOnAIPage,
    answer: answerTranscript,
    onStop: handleVoiceStop,
    cancelAnswer: () => {
      buddy.cancel();
      assistant?.cancel();
    },
    onExit: () => setVoiceMode(false),
  });

  // ── Context: picks, pills ──────────────────────────────────────────────────
  const kbCount = collections.length + fileScopes.length + folderScopes.length;
  const handlePick = useCallback(
    (item: PickedContext): boolean => {
      const result = addPicked(selectionsRef.current, item, kbCount);
      if ('error' in result) {
        toast.error(result.error, { duration: 2500 });
        return false;
      }
      selectionsRef.current = result.next;
      setSelections(result.next);
      return true;
    },
    [kbCount],
  );
  const handleUnpick = useCallback((target: ContextRef): void => {
    setSelections(s => removePicked(s, target));
  }, []);
  const pickedRefs = useMemo(() => pickedRefsOf(selections), [selections]);

  const trayItems = useMemo<ComposerTrayItem[]>(() => {
    const items: ComposerTrayItem[] = [];
    if (designMode?.active) {
      items.push({
        key: 'design-lock',
        icon: <Lock className='size-3.5' aria-hidden />,
        label: '/design',
        title: 'Design is locked: every message runs /design. Remove to send plain messages.',
        onRemove: () => designMode.exit(),
      });
    }
    if (pendingSelection) {
      items.push({
        key: 'design-selection',
        icon: <MousePointerClick className='size-4' aria-hidden />,
        label: pendingSelection.label,
        title: `Your next message applies to this ${pendingSelection.scope}: <${pendingSelection.tagName}> ${pendingSelection.label}`,
        onRemove: () => designStudio?.clearPendingSelection(),
      });
    }
    if (pageSelectionValue) {
      items.push({
        key: 'page-selection',
        icon: <TextQuote className='size-4' aria-hidden />,
        label: pageSelectionValue.text,
        title: `Your next message applies to this passage from ${pageSelectionValue.title}:\n\n${pageSelectionValue.text.slice(0, 400)}`,
        onRemove: () => pageSelection?.clearSelection(),
      });
    }
    if (activeStudioMode) {
      items.push({
        key: `studio-${activeStudioMode.name}`,
        icon: <Sparkles className='size-4' aria-hidden />,
        label: activeStudioMode.label,
        title: `This message will run as /${activeStudioMode.name}. Remove to send it as a normal message.`,
        tone: 'accent',
        onRemove: () => setDismissedStudioIntent(activeStudioMode.name),
      });
    }
    items.push(
      ...selectionTrayItems(selections, handleUnpick).filter(
        item => !(folderAccess && item.key.startsWith('local-')),
      ),
    );
    items.push(
      ...knowledgeTrayItems(collections, folderScopes, fileScopes, {
        collection: id => setCollections(prev => prev.filter(c => c.id !== id)),
        folder: id => setFolderScopes(prev => prev.filter(f => f.id !== id)),
        file: id => setFileScopes(prev => prev.filter(f => f.id !== id)),
      }),
    );
    return items;
  }, [
    designMode,
    designStudio,
    pendingSelection,
    pageSelection,
    pageSelectionValue,
    activeStudioMode,
    selections,
    handleUnpick,
    collections,
    folderScopes,
    fileScopes,
    folderAccess,
  ]);

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>): void => {
    const files = e.target.files;
    if (files && files.length > 0) void handleFilesAdded(Array.from(files));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const aiScreenCommands = useMemo(() => commandsForSurface('ai-screen'), []);
  const harnessAvailable = (agentModelsData?.models ?? []).some(
    m => m.provider === 'local-harness',
  );

  if (voiceMode) {
    return (
      <>
        {voiceStageHost &&
          createPortal(
            <div className='absolute inset-0 z-30 bg-background'>
              <div className='mx-auto flex h-full max-w-xl'>
                <VoiceStage
                  studioMode={voiceStudioMode}
                  messages={voiceMessages}
                  chatTitle={voiceChatTitle}
                />
              </div>
            </div>,
            voiceStageHost,
          )}
      </>
    );
  }

  return (
    <div className='relative'>
      <input
        ref={fileInputRef}
        type='file'
        multiple
        onChange={handleFileInputChange}
        className='hidden'
        aria-label='Upload files'
      />
      <AIComposerBox
        ref={composerRef}
        modelAgentSlug={modelAgentSlug}
        value={value}
        onValueChange={setValue}
        {...(placeholder ? { placeholder } : {})}
        {...(autoFocus ? { autoFocus } : {})}
        {...(lastUserMessage ? { lastUserMessage } : {})}
        isStreaming={pending || buddyWorking}
        onSubmit={submit}
        onStop={handleStop}
        sendTrackingMetadata={JSON.stringify(
          aiSendButtonTrackingMetadata({
            surface: 'page',
            model: effectiveModel,
            thinkingLevel: effectiveThinkingLevel,
            webSearchEnabled: webSearchAccessible ? webSearchEnabled : false,
            deepResearchEnabled: deepResearchAccessible ? deepResearchEnabled : false,
            createCanvasEnabled,
            attachmentsCount: attachments.length,
          }),
        )}
        trayItems={trayItems}
        attachments={attachments.map(a => ({
          key: a.id,
          file: a.file,
          onRemove: (): void => removeAttachment(a.id),
        }))}
        pickedRefs={pickedRefs}
        onPick={handlePick}
        onUnpick={handleUnpick}
        onUserTagsChange={setUserTags}
        commands={aiScreenCommands}
        plus={{
          onAttachFiles: () => fileInputRef.current?.click(),
          knowledge: {
            agent: selectedAgent,
            collections,
            folders: folderScopes,
            files: fileScopes,
            onChange: next => {
              setCollections(next.collections);
              setFolderScopes(next.folders);
              setFileScopes(next.files);
            },
          },
          createCanvasEnabled,
          onCreateCanvasToggle: () => setCreateCanvasEnabled(v => !v),
          webSearchEnabled: webSearchAccessible && webSearchEnabled,
          webSearchAccessible,
          onWebSearchToggle: () => {
            if (webSearchAccessible) setWebSearchEnabled(v => !v);
          },
          deepResearchEnabled: deepResearchAccessible && deepResearchEnabled,
          deepResearchAccessible,
          onDeepResearchToggle: () => {
            if (deepResearchAccessible) setDeepResearchEnabled(v => !v);
          },
          ...(harnessAvailable && {
            extra: (
              <PlusMenuChoice
                icon={<Box className='size-[18px] shrink-0 text-muted-foreground' aria-hidden />}
                label='Sandbox'
                value={sandboxMode}
                options={SANDBOX_MODE_OPTIONS.map(o => ({
                  value: o.value,
                  label: o.shortLabel,
                  description: o.description,
                }))}
                onChange={setSandboxMode}
                disabled={pending}
                trackName='SELECT_SANDBOX_MODE'
              />
            ),
          }),
        }}
        agent={
          showAgentSelector
            ? {
                agents,
                selectedSlug: selectedAgentSlug,
                isAuto: isAutoOn,
                canAuto: assistant !== undefined,
                disabled: pending,
                onSelect: (slug): void => {
                  setAuto(false);
                  if (slug === null) rememberNoAgentChoice('ask-ai');
                  if (slug === selectedAgentSlug) return;
                  setSelectedAgentSlug(slug);
                  onAgentChange?.(slug, contextForAgentSwitch());
                },
                onSelectAuto: (): void => {
                  setAuto(true);
                  rememberNoAgentChoice('auto');
                  if (selectedAgentSlug !== null) {
                    setSelectedAgentSlug(null);
                    onAgentChange?.(null, contextForAgentSwitch());
                  }
                },
              }
            : null
        }
        model={{
          models: modelsArePreviousAgent ? [] : (agentModelsData?.models ?? []),
          defaultModel: modelsArePreviousAgent ? null : (agentModelsData?.defaultModel ?? null),
          defaultModelName: modelsArePreviousAgent
            ? null
            : (agentModelsData?.defaultModelName ?? null),
          selectedModel: effectiveModel,
          onSelectModel: setSelectedModel,
          thinkingLevel: effectiveThinkingLevel,
          onSelectThinking: setThinkingLevel,
          loading: modelsArePreviousAgent || modelsLoading,
          disabled: pending,
          provider: chatProvider,
        }}
        fast={instant ? null : { enabled: fastMode, onToggle: toggleFastMode, disabled: pending }}
        localOnlyReason={localFolder ? 'Folder chats run on a local CLI on this computer.' : null}
        projectFolder={projectFolder}
        plan={
          localFolder
            ? {
                onToggle: () => setPlanMode(on => !on),
                ready:
                  planAwaitingApproval && planMode && !pending && !queued
                    ? { onBuild: buildPlan, onDismiss: () => setPlanAwaitingApproval(false) }
                    : null,
              }
            : null
        }
        queued={
          queued
            ? {
                text: queued.text,
                attachmentCount: queued.attachments.length,
                onSendNow: handleStop,
                onRemove: removeQueued,
              }
            : null
        }
        footerExtra={
          localFolder ? (
            <ComposerPermissionPicker
              value={permissionMode}
              options={RUNTIME_MODES.map(mode => ({ mode }))}
              onChange={setPermissionMode}
              isDefault={permissionMode === DEFAULT_RUNTIME_MODE}
              plan={{ on: planMode, onChange: setPlanMode }}
            />
          ) : null
        }
        below={
          folderAccess ? (
            <>
              <ComposerFolderPicker
                value={localFolder}
                projects={[
                  ...(localFolder ? [localFolder] : []),
                  ...attachedFolders.folders.filter(f => f.path !== localFolder?.path),
                ]}
                onSelect={setLocalFolder}
                onOpenFolder={folderPicker.pick}
                onClear={(): void => {
                  if (lastUserMessage) setFolderDetached(true);
                  setLocalFolder(null);
                }}
                disabledReason={
                  !localFolder && localModels.length === 0
                    ? 'Connect Claude Code or Codex in Settings → Local harness to work in a folder'
                    : null
                }
              />
              {localFolder && (
                <>
                  <span
                    className='pointer-events-none mx-0.5 h-3.5 w-px select-none bg-border'
                    aria-hidden
                  />
                  <ComposerWorkspacePicker
                    value={worktreeMode ? 'worktree' : 'checkout'}
                    onChange={setWorkspaceMode}
                    projectPath={localFolder.path}
                  />
                </>
              )}
              {localFolder && folderBranch && (
                <>
                  <span
                    className='pointer-events-none mx-0.5 h-3.5 w-px select-none bg-border'
                    aria-hidden
                  />
                  <ComposerBranchPicker
                    value={
                      worktreeMode
                        ? (localFolder.worktreeBranch ?? localFolder.baseBranch ?? folderBranch)
                        : folderBranch
                    }
                    refs={
                      worktreeMode && localFolder.worktreeBranch
                        ? [{ name: localFolder.worktreeBranch }, ...folderGit.refs]
                        : folderGit.refs
                    }
                    onChange={branch => {
                      if (worktreeLocked) {
                        if (branch !== localFolder.worktreeBranch) explainWorktreeLock();
                      } else if (worktreeMode) {
                        updateLocalFolder({ baseBranch: branch });
                      } else if (branch !== folderBranch) {
                        void switchFolderBranch(branch);
                      }
                    }}
                    onCreate={branch => {
                      if (worktreeLocked) explainWorktreeLock();
                      else if (worktreeMode) updateLocalFolder({ worktreeBranch: branch });
                      else void switchFolderBranch(branch, true);
                    }}
                    showStartFromRemote={worktreeMode && !worktreeLocked}
                    startFromRemote={Boolean(localFolder.startFromRemote)}
                    onStartFromRemoteChange={value => updateLocalFolder({ startFromRemote: value })}
                    status={
                      switchingBranch || folderGit.status === 'idle' ? 'loading' : folderGit.status
                    }
                    onRetry={folderGit.reload}
                  />
                  {worktreeMode && (
                    <span className='truncate px-1 text-muted-foreground'>
                      from {localFolder.baseBranch ?? folderBranch}
                    </span>
                  )}
                  {worktreeLocked && (
                    <ComposerWorktreeMenu
                      status={worktreeStatus}
                      busy={worktreeBusy}
                      onOpen={() => void runWorktreeAction('status')}
                      onCommit={() => void runWorktreeAction('commit')}
                      onDiscard={() => void runWorktreeAction('discard')}
                      onRemove={() => void runWorktreeAction('remove')}
                      onPush={() => void runWorktreeAction('push')}
                      onOpenPullRequest={openPullRequest}
                    />
                  )}
                </>
              )}
              {folderRunsOn && (
                <span
                  className='ms-auto truncate px-2'
                  title={folderDevice ? `Runs on ${folderRunsOn} on ${folderDevice}` : undefined}
                >
                  Runs on {folderRunsOn}
                </span>
              )}
            </>
          ) : null
        }
        onEnterVoiceMode={() => setVoiceMode(true)}
        onFilesPasted={files => void handleFilesAdded(files)}
      />
      {hideDisclaimer ? null : (
        <p className='mt-1.5 text-center text-[11px] text-muted-foreground/80'>
          Xyne can make mistakes. Verify important details.
        </p>
      )}
    </div>
  );
});
