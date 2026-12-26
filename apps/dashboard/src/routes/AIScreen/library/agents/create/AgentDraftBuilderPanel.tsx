import { useCallback, useMemo, useRef, type ReactElement } from 'react';
import type { AgentDraftProps, FlowDefinition } from '@xyne/shared';
import { toast } from 'sonner';
import { FollowUpSuggestions } from '@/components/AIScreen/FollowUpSuggestions';
import XyneAISidebar from '@/components/Chat/XyneAISidebar/XyneAISidebar';
import { XyneAIStar } from '@/components/icons/xyne-ai';
import type { PendingAction } from '@/components/Chat/XyneAISidebar/utils/XyneAITypes';
import { FlowDraftScopeContext, type FlowDraftScope } from '@/components/flowUI/FlowContext';
import {
  asTyped,
  editedTextError,
  EDITS_STATE_KEY,
  isCutText,
} from '@/components/flowUI/nodes/agent/useDraftAgentEditor';
import { useClawAvailableTools } from '@/hooks/useClawAvailableTools';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import { effectiveSlug, type WizardState } from '../../../../ClawAgentsScreen/create/wizardState';
import { wizardStateFromAgent } from './agentDraft';
import { buildHiddenContext } from './agentBuilderPrompt';
import { bareToolSlug, paramsToDraftPatch, type DraftPatchContext } from './agentDraftPatch';
import { BUILDER_DRIVER_SLUG } from '../detail/AgentBuilderPanel';

const DRAFT_TOOLS = new Set(['create-agent', 'update-agent']);

const APPROVE_ACTIONS = new Set(['approve-write', 'approve-continue']);

const AGENT_CARD_APPROVE = 'agent-draft-approve';

const UPDATE_AGENT_TOOL = 'update-agent';

function patchContextFor(tool: string, saved: WizardState | null): DraftPatchContext {
  if (tool !== UPDATE_AGENT_TOOL) return {};
  return {
    toolsIntent: 'merge',
    ...(saved ? { anchorPrompt: saved.systemPrompt } : {}),
  };
}

type DraftedParams = Record<string, unknown> & { description?: string; systemPrompt?: string };

function agentCardParams(flow: FlowDefinition): DraftedParams | null {
  const props = flow.components.find(component => component.type === 'agent')?.props as
    | AgentDraftProps
    | undefined;
  if (!props || props.variant !== 'draft') return null;

  const { agent, toolSelection } = props;
  const selected = [
    ...(toolSelection?.subagents ?? []),
    ...(toolSelection?.direct ?? []),
    ...(toolSelection?.custom ?? []),
  ];
  const tools = selected.length > 0 ? selected : (agent.capabilities ?? []).map(c => c.id);

  return {
    name: asTyped(agent.name),
    slug: agent.slug,
    ...(agent.description ? { description: asTyped(agent.description) } : {}),
    ...(agent.color ? { color: agent.color } : {}),
    ...(agent.systemPrompt ? { systemPrompt: asTyped(agent.systemPrompt) } : {}),
    tools,
  };
}

function parseFlowParams(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The next step of building an agent, for people who don't know what to ask; one click sends it. */
const WELCOME_PROMPTS = [
  'What kinds of agents can I build?',
  'Help me work out what my agent should do',
  'Write the instructions from what I’ve filled in',
  'Which tools does this agent need?',
];

/** Shown before the first message: how building with Xyne AI works, and where to start. */
function BuilderWelcome({ onAsk }: { onAsk: (query: string) => void }): ReactElement {
  return (
    <div className='flex flex-col gap-4 px-6 py-6'>
      <div className='flex items-start gap-2.5'>
        <span className='mt-0.5 shrink-0'>
          <XyneAIStar size={18} />
        </span>
        <div className='flex flex-col gap-2 text-sm leading-relaxed text-foreground'>
          <p>Hi! Let&apos;s build your agent together. Here&apos;s how it works:</p>
          <ol className='list-decimal space-y-1 pl-5'>
            <li>Tell me the job you want it to do, in your own words.</li>
            <li>I&apos;ll fill in its name, instructions and tools on the left.</li>
            <li>
              Check it, change anything you like, then choose{' '}
              <span className='font-medium'>Create agent</span>.
            </li>
          </ol>
          <p className='text-muted-foreground'>
            Already filled in part of the form? I&apos;ll build on what&apos;s there.
          </p>
        </div>
      </div>
      <FollowUpSuggestions
        className='mt-0 pl-6'
        title='Try asking'
        suggestions={WELCOME_PROMPTS}
        onSelect={onAsk}
        messageId='agent-builder-welcome'
        trackContext={{ surface: 'agent-builder' }}
      />
    </div>
  );
}

interface AgentDraftBuilderPanelProps {
  draft: WizardState;
  /** A message to send for the user (a welcome pick, or the form's Write with Xyne AI). */
  ask: { query: string; nonce: number } | null;
  onAsk: (query: string) => void;
  onApplyPatch: (patch: Partial<WizardState>) => void;
  onBusyChange?: (busy: boolean) => void;
  onAgentCreated?: (slug: string) => void;
  createdSlug?: string | null;
  savedAgent?: Agent | undefined;
  onRequestSave?: () => Promise<void>;
}

export function AgentDraftBuilderPanel({
  draft,
  ask,
  onAsk,
  onApplyPatch,
  onBusyChange,
  onAgentCreated,
  createdSlug,
  savedAgent,
  onRequestSave,
}: AgentDraftBuilderPanelProps): ReactElement {
  const { data: catalog, isPending: catalogPending } = useClawAvailableTools();

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;

  // Nothing is sent on open: the chat waits for the user. An `ask` made before the tool
  // catalogue loads is held until it does, so the AI sees what it can grant.

  const createdSlugRef = useRef(createdSlug);
  createdSlugRef.current = createdSlug;

  const savedState = useMemo(
    () => (savedAgent ? wizardStateFromAgent(savedAgent) : null),
    [savedAgent],
  );
  const savedStateRef = useRef<WizardState | null>(savedState);
  savedStateRef.current = savedState;

  const seenCardsRef = useRef<Set<string>>(new Set());

  const hiddenContext = useCallback(
    () =>
      buildHiddenContext(
        draftRef.current,
        catalogRef.current,
        createdSlugRef.current,
        savedStateRef.current,
      ),
    [],
  );

  const applyProposal = useCallback(
    (params: Record<string, unknown>, context: DraftPatchContext = {}): void => {
      const { patch, problems } = paramsToDraftPatch(
        params,
        draftRef.current,
        catalogRef.current,
        context,
      );

      problems.forEach(problem => toast.warning(problem, { duration: Infinity }));

      if (Object.keys(patch).length === 0) {
        if (problems.length === 0) toast.info('Nothing in that proposal applied to the draft');
        return;
      }

      onApplyPatch(patch);
    },
    [onApplyPatch],
  );

  const onInterceptPendingAction = useCallback(
    (action: PendingAction, approved: boolean): boolean => {
      const tool = bareToolSlug(action.tool);
      if (!DRAFT_TOOLS.has(tool)) return false;
      if (approved) applyProposal(action.params, patchContextFor(tool, savedStateRef.current));
      return true;
    },
    [applyProposal],
  );

  const draftScope = useMemo<FlowDraftScope>(
    () => ({
      claims: (flow: FlowDefinition): boolean => {
        const data = flow.data ?? {};
        if (data['actionType'] === 'agent-card' && data['variant'] === 'draft') return true;
        if (data['actionType'] !== 'write') return false;
        return typeof data['tool'] === 'string' && DRAFT_TOOLS.has(bareToolSlug(data['tool']));
      },
      onCardSeen: (flow: FlowDefinition): void => {
        if (seenCardsRef.current.has(flow.screenId)) return;
        seenCardsRef.current.add(flow.screenId);

        const cardParams = agentCardParams(flow);
        if (cardParams) {
          // A new card replaces a text taken from one that shows it only in part.
          applyProposal(
            cardParams,
            isCutText(draftRef.current.systemPrompt) ? { anchorPrompt: '' } : {},
          );
          return;
        }

        const data = flow.data ?? {};
        const tool = typeof data['tool'] === 'string' ? bareToolSlug(data['tool']) : '';
        if (!DRAFT_TOOLS.has(tool)) return;
        const params = parseFlowParams(data['params']);
        if (params) applyProposal(params, patchContextFor(tool, savedStateRef.current));
      },
      valuesForSubmit: (flow: FlowDefinition, actionId: string): Record<string, unknown> | null => {
        const drafted = actionId === AGENT_CARD_APPROVE ? agentCardParams(flow) : null;
        if (drafted === null) return null;
        const draft = draftRef.current;
        const description = draft.description.trim();
        const systemPrompt = draft.systemPrompt.trim();
        const error =
          editedTextError('description', drafted.description ?? '', description) ??
          editedTextError('systemPrompt', drafted.systemPrompt ?? '', systemPrompt);
        if (error) throw new Error(error);
        return {
          [EDITS_STATE_KEY]: {
            name: draft.name.trim(),
            slug: effectiveSlug(draft),
            // Unchanged texts stay as drafted: the card may show a long one only in part.
            ...(description === (drafted.description ?? '') ? {} : { description }),
            ...(systemPrompt === (drafted.systemPrompt ?? '') ? {} : { systemPrompt }),
            toolSelection: {
              subagents: draft.tools.subagents,
              direct: draft.tools.direct,
              custom: draft.tools.custom,
              callableAgents: draft.tools.callableAgents,
            },
          },
        };
      },
      onApplied: (actionId: string, flow: FlowDefinition): void => {
        if (actionId === AGENT_CARD_APPROVE) {
          if (agentCardParams(flow) === null) return;
          const slug = effectiveSlug(draftRef.current);
          if (slug) onAgentCreated?.(slug);
          return;
        }
        if (!APPROVE_ACTIONS.has(actionId)) return;
        void onRequestSave?.().catch((err: unknown) => {
          toast.error(err instanceof Error ? err.message : 'Could not save this agent');
        });
      },
    }),
    [applyProposal, onAgentCreated, onRequestSave],
  );

  return (
    <div className='agent-builder-pane flex h-full min-h-0 flex-col border-l border-border bg-background'>
      <div className='min-h-0 flex-1'>
        <FlowDraftScopeContext.Provider value={draftScope}>
          <XyneAISidebar
            channelId={null}
            variant='sidebar'
            forcedAgentSlug={BUILDER_DRIVER_SLUG}
            startFreshChat
            initialQuery={ask?.query ?? ''}
            {...(ask && !catalogPending ? { autoSendNonce: ask.nonce } : {})}
            emptyState={<BuilderWelcome onAsk={onAsk} />}
            hiddenContext={hiddenContext}
            onInterceptPendingAction={onInterceptPendingAction}
            {...(onBusyChange ? { onStreamingChange: onBusyChange } : {})}
            composerPlaceholder={
              createdSlug
                ? 'Ask Xyne AI to change this agent…'
                : 'Describe what your agent should do…'
            }
            showAgentHeader
            hideAgentName
            roomyContent
            hideEmptyStateSuggestions
            hideHeader
            hideHeaderClose
            hideBackgroundStreamNotice
          />
        </FlowDraftScopeContext.Provider>
      </div>
    </div>
  );
}
