import { useCallback, useMemo, useRef, type ReactElement } from 'react';
import type { AgentDraftProps, FlowDefinition } from '@xyne/shared';
import { toast } from 'sonner';
import { FollowUpSuggestions } from '@/components/AIScreen/FollowUpSuggestions';
import XyneAISidebar from '@/components/Chat/XyneAISidebar/XyneAISidebar';
import { XyneAIStar } from '@/components/icons/xyne-ai';
import type { PendingAction } from '@/components/Chat/XyneAISidebar/utils/XyneAITypes';
import { FlowDraftScopeContext, type FlowDraftScope } from '@/components/flowUI/FlowContext';
import { useClawAvailableTools } from '@/hooks/useClawAvailableTools';
import {
  AGENT_CARD_APPROVE,
  AGENT_EDITS_KEY,
  agentDraftPromptQuery,
  isOpenPrompt,
} from '@/services/claw/agentDraftPrompt';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import { cardOrigin, openCardTexts, type CardOrigin } from '@/services/claw/sealedCard';
import { hasSealedText } from '../../../../../../../../packages/xyne-claw-shared/src/text-refs';
import { queryClient } from '@/services/clients/queryClient';
import { effectiveSlug, type WizardState } from '../../../../ClawAgentsScreen/create/wizardState';
import { wizardStateFromAgent } from './agentDraft';
import { buildHiddenContext } from './agentBuilderPrompt';
import { bareToolSlug, paramsToDraftPatch, type DraftPatchContext } from './agentDraftPatch';
import { BUILDER_DRIVER_SLUG } from '../detail/AgentBuilderPanel';

const DRAFT_TOOLS = new Set(['create-agent', 'update-agent']);

const APPROVE_ACTIONS = new Set(['approve-write', 'approve-continue']);

const UPDATE_AGENT_TOOL = 'update-agent';

function patchContextFor(tool: string, saved: WizardState | null): DraftPatchContext {
  if (tool !== UPDATE_AGENT_TOOL) return {};
  return {
    toolsIntent: 'merge',
    ...(saved ? { anchorPrompt: saved.systemPrompt } : {}),
  };
}

function agentCardParams(flow: FlowDefinition): Record<string, unknown> | null {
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
    name: agent.name,
    slug: agent.slug,
    ...(agent.description ? { description: agent.description } : {}),
    ...(agent.color ? { color: agent.color } : {}),
    tools,
  };
}

/** The draft request a card stands for, and the phase it shows. */
function agentCardRequest(flow: FlowDefinition): { requestId: string; phase: string } {
  const props = flow.components.find(component => component.type === 'agent')?.props as
    | AgentDraftProps
    | undefined;
  const requestId = flow.data?.['requestId'];
  return {
    requestId: typeof requestId === 'string' ? requestId : '',
    phase: props?.phase ?? 'pending',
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
  /** Each card's prompt as the form had it: what it held when the card came, then the card's own once loaded. */
  const cardPromptsRef = useRef<Map<string, string>>(new Map());
  const latestCardRef = useRef('');
  /** The last proposal to be put in the form: each waits for the one before, so the newest stays. */
  const lastProposalRef = useRef<Promise<void>>(Promise.resolve());
  /** Cards whose fields aren't in the form yet. */
  const openingCardsRef = useRef<Set<string>>(new Set());
  /** The form's description when a card came whose own couldn't be opened here. */
  const shutDescriptionsRef = useRef<Map<string, string>>(new Map());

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

  // A proposal's free text is opened here first; the form never takes a sealed one. Resolves to
  // the names of the fields that stayed shut.
  const applySealedProposal = useCallback(
    (
      origin: CardOrigin,
      params: Record<string, unknown>,
      context: DraftPatchContext = {},
    ): Promise<string[]> => {
      const opening = openCardTexts(origin, params).catch(() => params);
      const applied = lastProposalRef.current.then(async () => {
        const fields = Object.entries(await opening);
        const shut = fields.filter(([, value]) => hasSealedText(value)).map(([name]) => name);
        if (shut.length > 0) {
          toast.warning("Couldn't open part of that proposal here, so the form doesn't show it.");
        }
        applyProposal(Object.fromEntries(fields.filter(([name]) => !shut.includes(name))), context);
        return shut;
      });
      lastProposalRef.current = applied.then(
        () => undefined,
        () => undefined,
      );
      return applied;
    },
    [applyProposal],
  );

  // The card holds no prompt: it is loaded by the draft's request id, then put in the form like the rest.
  const applyCardPrompt = useCallback(
    async (flow: FlowDefinition): Promise<void> => {
      const { requestId, phase } = agentCardRequest(flow);
      if (!requestId) return;
      const before = draftRef.current.systemPrompt.trim();
      latestCardRef.current = requestId;
      cardPromptsRef.current.set(requestId, before);
      const prompt = await queryClient
        .fetchQuery(agentDraftPromptQuery(requestId, phase))
        .catch(() => undefined);
      if (latestCardRef.current !== requestId) return;
      if (!isOpenPrompt(prompt)) {
        toast.warning(
          "Couldn't open the draft's instructions here, so the form doesn't show them.",
        );
        return;
      }
      cardPromptsRef.current.set(requestId, prompt.trim());
      // Typed in the form while this loaded: the user's text stays.
      if (draftRef.current.systemPrompt.trim() !== before) return;
      applyProposal({ systemPrompt: prompt });
    },
    [applyProposal],
  );

  const onInterceptPendingAction = useCallback(
    (action: PendingAction, approved: boolean, origin: CardOrigin): boolean => {
      const tool = bareToolSlug(action.tool);
      if (!DRAFT_TOOLS.has(tool)) return false;
      if (approved) {
        void applySealedProposal(
          origin,
          action.params,
          patchContextFor(tool, savedStateRef.current),
        );
      }
      return true;
    },
    [applySealedProposal],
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
          const { screenId } = flow;
          openingCardsRef.current.add(screenId);
          void applySealedProposal(cardOrigin(flow), cardParams)
            .then(shut => {
              if (shut.includes('description')) {
                shutDescriptionsRef.current.set(screenId, draftRef.current.description.trim());
              }
            })
            .finally(() => openingCardsRef.current.delete(screenId));
          void applyCardPrompt(flow);
          return;
        }

        const data = flow.data ?? {};
        const tool = typeof data['tool'] === 'string' ? bareToolSlug(data['tool']) : '';
        if (!DRAFT_TOOLS.has(tool)) return;
        const params = parseFlowParams(data['params']);
        if (params) {
          void applySealedProposal(
            cardOrigin(flow),
            params,
            patchContextFor(tool, savedStateRef.current),
          );
        }
      },
      valuesForSubmit: (flow: FlowDefinition, actionId: string): Record<string, unknown> | null => {
        if (actionId !== AGENT_CARD_APPROVE || agentCardParams(flow) === null) return null;
        // Its fields aren't in the form yet: it is created as the card shows it.
        if (openingCardsRef.current.has(flow.screenId)) return null;
        const draft = draftRef.current;
        const description = draft.description.trim();
        const systemPrompt = draft.systemPrompt.trim();
        const cardPrompt = cardPromptsRef.current.get(agentCardRequest(flow).requestId);
        return {
          [AGENT_EDITS_KEY]: {
            name: draft.name.trim(),
            slug: effectiveSlug(draft),
            // One the form couldn't take, and nobody typed since: the card's own is sent (withOpenedDescription).
            ...(shutDescriptionsRef.current.get(flow.screenId) === description
              ? {}
              : { description }),
            // Only one changed in the form: the draft's own is used as it is.
            ...(systemPrompt !== cardPrompt ? { systemPrompt } : {}),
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
    [applyCardPrompt, applySealedProposal, onAgentCreated, onRequestSave],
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
