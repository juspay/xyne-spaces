import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { cn } from '@/utils/classNames';
import {
  Ai01,
  AtMark,
  Bot,
  FolderDefault,
  GraduationHat,
  PencilEditLine,
  PlusDefault,
  Tools,
  UserBot,
  UserDefault,
} from '@xyne/icons';
import { ChevronLeft, Loader2 } from 'lucide-react';
import { isCutText } from '@/components/flowUI/nodes/agent/useDraftAgentEditor';
import { Button } from '@/components/ui/Button/index';
import { Popover } from '@/components/ui/Popover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { AgentColorRow } from './AgentColorRow';
import { useAuth } from '@/hooks/useAuth';
import { useAgentNameCheck } from '@/hooks/useAgentNameCheck';
import { useCreateClawAgent } from '@/hooks/useCreateClawAgent';
import {
  INITIAL_WIZARD_STATE,
  effectiveSlug,
  slugify,
  type WizardState,
} from '../../../../ClawAgentsScreen/create/wizardState';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import { wizardStateFromAgent } from './agentDraft';
import { useSaveClawAgent } from './useSaveClawAgent';
import { LibraryIconTile } from '../../shared/components/LibraryCard';
import { AutoWidthInput } from '../../shared/primitives/AutoWidthInput';
import { BuiltinCapabilityRow } from '../../shared/pickers/builtin/BuiltinCapabilityRow';
import { KnowledgeCapabilityRow } from '../../shared/pickers/knowledge/KnowledgeCapabilityRow';
import { McpCapabilityRow } from '../../shared/pickers/mcp/McpCapabilityRow';
import { SkillsCapabilityRow } from '../../shared/pickers/skill/SkillsCapabilityRow';
import { SubagentCapabilityRow } from '../../shared/pickers/subagent/SubagentCapabilityRow';
import { CallableAgentCapabilityRow } from '../../shared/pickers/callableAgent/CallableAgentCapabilityRow';
import { PropertyRow } from '../../shared/pickers/CapabilitySection';

const PROMPT_MIN_HEIGHT = 200;
const PROMPT_FLASH_MS = 1400;
const PROMPT_PLACEHOLDER =
  'Give your agent instructions: what it should do, how it should reply and what it should avoid.\n\n' +
  'For example: You help our support team. When someone shares a ticket, sum up the problem, suggest a reply and link related docs. Keep answers short and never promise refunds.';

type PropertyKind = 'builtin' | 'subagents' | 'skills' | 'knowledge' | 'agents';

/** What else an agent can use beyond MCP, each with a plain hint; the Add button names them all. */
const MORE_PROPERTIES: readonly {
  kind: PropertyKind;
  /** Its word in the button, e.g. "Add tools, subagents, skills or knowledge". */
  short: string;
  label: string;
  hint: string;
  icon: ReactElement;
}[] = [
  {
    kind: 'builtin',
    short: 'tools',
    label: 'Built-in tools',
    hint: 'Ready-made tools, like reading files',
    icon: <Tools className='size-4' />,
  },
  {
    kind: 'subagents',
    short: 'subagents',
    label: 'Subagents',
    hint: 'Specialists it hands a task to',
    icon: <UserBot className='size-4' />,
  },
  {
    kind: 'skills',
    short: 'skills',
    label: 'Skills',
    hint: 'How-to guides for specific work',
    icon: <GraduationHat className='size-4' />,
  },
  {
    kind: 'knowledge',
    short: 'knowledge',
    label: 'Knowledge',
    hint: 'Documents and folders it reads',
    icon: <FolderDefault className='size-4' />,
  },
  {
    kind: 'agents',
    short: 'agents',
    label: 'Agents',
    hint: 'Other agents it can hand work to',
    icon: <Bot className='size-4' />,
  },
];

function comparable(state: WizardState): string {
  return JSON.stringify([
    state.name.trim(),
    effectiveSlug(state),
    state.description.trim(),
    state.systemPrompt.trim(),
    state.color,
    state.tools,
    [...state.selectedSkillIds].sort(),
    state.selectedKbScope,
    state.selectedKbResources,
  ]);
}

interface DraftErrors {
  name?: string;
  slug?: string;
  description?: string;
  systemPrompt?: string;
}

interface ClawAgentCreateV2Props {
  agent?: Agent;
  draft?: WizardState;
  onDraftChange?: (patch: Partial<WizardState>) => void;
  busy?: boolean;
  instructionsPatchNonce?: number;
  hideBack?: boolean;
  hideSubmit?: boolean;
  registerSave?: (save: ((options?: { quiet?: boolean }) => Promise<void>) | null) => void;
  /** The create page's bar: title, Cancel and the main button on top instead of at the bottom. */
  pageBar?: { title: string; hint?: ReactNode };
  /** Sends a request to the Xyne AI chat beside the form (the create page). */
  onAskAi?: (prompt: string) => void;
}

const ClawAgentCreateV2 = ({
  agent,
  draft,
  onDraftChange,
  busy = false,
  instructionsPatchNonce = 0,
  hideBack = false,
  hideSubmit = false,
  registerSave,
  pageBar,
  onAskAi,
}: ClawAgentCreateV2Props = {}): ReactElement => {
  const isEdit = agent !== undefined;
  // The page bar carries Cancel, so the form's own Back would be a second way out.
  const showBack = !hideBack && !pageBar;
  const navigate = useNavigate();
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  const libraryPath = workspaceId ? `/${workspaceId}/ai/library` : '/ai/library';

  const { user } = useAuth();
  const builtBy = agent?.owner?.name ?? agent?.owner?.email ?? user?.name ?? user?.email ?? 'you';

  const nameRef = useRef<HTMLInputElement>(null);
  const slugRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const [showErrors, setShowErrors] = useState(false);

  const [internalState, setInternalState] = useState<WizardState>(() =>
    agent ? wizardStateFromAgent(agent) : INITIAL_WIZARD_STATE,
  );
  const state = draft ?? internalState;
  const update = useCallback(
    (patch: Partial<WizardState>) => {
      if (onDraftChange) onDraftChange(patch);
      else setInternalState(prev => ({ ...prev, ...patch }));
    },
    [onDraftChange],
  );

  useLayoutEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, PROMPT_MIN_HEIGHT)}px`;
  }, [state.systemPrompt]);

  useLayoutEffect(() => {
    const el = descriptionRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [state.description]);

  const [promptFlash, setPromptFlash] = useState(false);
  const seenPatchNonce = useRef(instructionsPatchNonce);
  useEffect(() => {
    if (instructionsPatchNonce === seenPatchNonce.current) return;
    seenPatchNonce.current = instructionsPatchNonce;
    setPromptFlash(true);
    const timer = window.setTimeout(() => setPromptFlash(false), PROMPT_FLASH_MS);
    return (): void => window.clearTimeout(timer);
  }, [instructionsPatchNonce]);

  const returnTo = useSearchParams()[0].get('returnTo');
  // Set only when opened from an SDLC hub, so it wins after create too.
  const leavePath =
    returnTo?.startsWith('/') && !returnTo.startsWith('//')
      ? returnTo
      : isEdit
        ? `${libraryPath}/agent/${agent.slug}?tab=persona`
        : libraryPath;

  const [colorOpen, setColorOpen] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  // MCP always shows; other kinds show once they hold something or are picked from the add menu.
  const [shownKinds, setShownKinds] = useState<ReadonlySet<PropertyKind>>(new Set());
  const [opening, setOpening] = useState<{ kind: PropertyKind; nonce: number } | null>(null);
  const addKind = (kind: PropertyKind): void => {
    setShownKinds(prev => new Set(prev).add(kind));
    setOpening(prev => ({ kind, nonce: (prev?.nonce ?? 0) + 1 }));
  };
  const rowProps = (kind: PropertyKind): { shown: boolean; openSignal: number } => ({
    shown: shownKinds.has(kind),
    openSignal: opening?.kind === kind ? opening.nonce : 0,
  });

  const slug = effectiveSlug(state);
  const nameCheck = useAgentNameCheck(isEdit ? '' : state.name.trim(), slug);
  const savedComparable = useMemo(
    () => (agent ? comparable(wizardStateFromAgent(agent)) : null),
    [agent],
  );
  const edited = savedComparable === null || comparable(state) !== savedComparable;

  const createMutation = useCreateClawAgent();
  const saveMutation = useSaveClawAgent(agent, { redirectOnSuccess: !registerSave });

  const errors = useMemo<DraftErrors>(() => {
    const next: DraftErrors = {};
    if (!state.name.trim()) next.name = 'Give your agent a name.';
    else if (nameCheck.nameError) next.name = nameCheck.nameError;
    // The handle comes from the name, so with no name only the name needs pointing at.
    if (!slug && state.name.trim()) next.slug = 'Add a handle so people can @mention this agent.';
    else if (slug && nameCheck.slugError) next.slug = nameCheck.slugError;
    if (!state.systemPrompt.trim()) {
      next.systemPrompt = 'Add instructions so the agent knows what it should do.';
    } else if (isCutText(state.systemPrompt)) {
      next.systemPrompt =
        'These instructions are shortened here. Create the agent from its card unchanged, or clear them.';
    }
    if (isCutText(state.description)) {
      next.description =
        'This description is shortened here. Create the agent from its card unchanged, or clear it.';
    }
    return next;
  }, [
    state.name,
    state.description,
    state.systemPrompt,
    slug,
    nameCheck.nameError,
    nameCheck.slugError,
  ]);

  const visibleErrors: DraftErrors = showErrors
    ? errors
    : {
        ...(nameCheck.nameError ? { name: nameCheck.nameError } : {}),
        ...(nameCheck.slugError ? { slug: nameCheck.slugError } : {}),
        ...(errors.description ? { description: errors.description } : {}),
        ...(errors.systemPrompt && isCutText(state.systemPrompt)
          ? { systemPrompt: errors.systemPrompt }
          : {}),
      };

  const liveRef = useRef({ state, errors });
  liveRef.current = { state, errors };

  // Point at the first thing that is missing instead of leaving people to hunt for it.
  const focusFirstError = (next: DraftErrors): void => {
    const target = next.name
      ? nameRef.current
      : next.slug
        ? slugRef.current
        : next.description
          ? descriptionRef.current
          : promptRef.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const { save: saveAgent } = saveMutation;
  const saveFromForm = useCallback(
    async (options?: { quiet?: boolean }): Promise<void> => {
      const { state: current, errors: currentErrors } = liveRef.current;
      if (Object.keys(currentErrors).length > 0) {
        if (!options?.quiet) {
          setShowErrors(true);
          focusFirstError(currentErrors);
        }
        throw new Error('Fix the highlighted fields before saving this agent.');
      }
      setShowErrors(false);
      await saveAgent(current, options);
    },
    [saveAgent],
  );

  useEffect(() => {
    if (!registerSave) return;
    registerSave(saveFromForm);
    return (): void => registerSave(null);
  }, [registerSave, saveFromForm]);

  // Cancel only asks when there is something to lose.
  const hasInput =
    comparable({ ...state, color: INITIAL_WIZARD_STATE.color }) !==
    comparable(INITIAL_WIZARD_STATE);
  const cancel = (): void => {
    if (hasInput) setConfirmLeave(true);
    else void navigate(leavePath);
  };

  // Names every kind on the button, so people see what they can add before opening it.
  const moreProperties = MORE_PROPERTIES.filter(({ kind }) => kind !== 'agents' || agent);
  const shortNames = moreProperties.map(({ short }) => short);
  const addMoreLabel = `Add ${shortNames.slice(0, -1).join(', ')} or ${shortNames.at(-1) ?? ''}`;

  const handleSubmit = (): void => {
    if (Object.keys(errors).length > 0) {
      setShowErrors(true);
      focusFirstError(errors);
      return;
    }
    setShowErrors(false);
    if (isEdit) {
      void saveMutation.save(state);
      return;
    }
    createMutation.mutate({
      slug,
      name: state.name.trim(),
      description: state.description.trim(),
      systemPrompt: state.systemPrompt.trim(),
      color: state.color,
      kbScope: state.selectedKbScope,
      knowledgeBase: state.selectedKbResources,
      tools: state.tools,
      skillIds: state.selectedSkillIds,
      research: {
        productId: state.researchAgentProductId,
        repositoryId: state.researchAgentRepositoryId,
      },
    });
  };

  return (
    <div className='flex h-full min-h-0 flex-col' data-component='ClawAgentCreateV2'>
      {pageBar && (
        <div className='flex shrink-0 items-center gap-3 border-b border-border px-6 py-3'>
          <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
            <h1 className='truncate text-base font-semibold leading-6 text-foreground'>
              {pageBar.title}
            </h1>
            {pageBar.hint && (
              <p className='text-xs leading-4 text-muted-foreground'>{pageBar.hint}</p>
            )}
          </div>
          {isEdit ? (
            <Button
              onClick={() => void navigate(`${libraryPath}/agent/${agent.slug}?tab=persona`)}
              className='shrink-0 rounded-xl'
              data-track-category='Claw Agents'
              data-track-name='Create agent v2: open created agent'
            >
              Open agent
            </Button>
          ) : (
            <>
              <Button
                variant='ghost'
                onClick={cancel}
                className='shrink-0 rounded-xl'
                data-track-category='Claw Agents'
                data-track-name='Create agent v2: cancel'
              >
                Cancel
              </Button>
              <Button
                onClick={handleSubmit}
                disabled={busy}
                loading={createMutation.isPending}
                title={busy ? 'Xyne AI is still updating the form' : undefined}
                className='shrink-0 rounded-xl'
                data-track-category='Claw Agents'
                data-track-name='Create agent v2: create'
              >
                Create agent
              </Button>
            </>
          )}
        </div>
      )}
      <div className='min-h-0 flex-1 overflow-y-auto no-scrollbar'>
        <div className='mx-auto flex w-full max-w-[720px] flex-col px-6 pb-16'>
          {showBack && (
            <button
              type='button'
              onClick={() => void navigate(leavePath)}
              data-track-category='Claw Agents'
              data-track-name='Create agent v2: back'
              className='-ml-1.5 mt-6 flex w-fit items-center gap-1 rounded-lg px-1.5 py-1 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
            >
              <ChevronLeft className='size-4' aria-hidden />
              Back
            </button>
          )}

          <div className='flex w-full items-start gap-5 pt-10'>
            <Popover
              open={colorOpen}
              onOpenChange={setColorOpen}
              side='bottom'
              align='start'
              sideOffset={8}
              trigger={
                <button
                  type='button'
                  aria-label='Change agent colour'
                  aria-haspopup='dialog'
                  aria-expanded={colorOpen}
                  data-track-category='Claw Agents'
                  data-track-name='Create agent v2: open colour picker'
                  className='group relative shrink-0 rounded-xl transition-transform hover:scale-105 active:scale-95 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
                >
                  <LibraryIconTile
                    name={state.name || 'Agent'}
                    color={state.color || '#6366f1'}
                    size='lg'
                  />
                  {/* Always shown, so the avatar reads as editable before anyone hovers it. */}
                  <span
                    aria-hidden
                    className='absolute -bottom-1.5 -right-1.5 flex size-6 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-xs transition-colors group-hover:text-foreground'
                  >
                    <PencilEditLine className='size-3.5' />
                  </span>
                </button>
              }
            >
              <div className='flex flex-col gap-2 p-3'>
                <p className='text-xs font-medium text-muted-foreground'>Colour</p>
                <AgentColorRow
                  color={state.color || '#6366f1'}
                  onChange={next => {
                    update({ color: next });
                    setColorOpen(false);
                  }}
                />
              </div>
            </Popover>

            <div className='flex min-w-0 flex-1 flex-col gap-1 pt-2'>
              <input
                ref={nameRef}
                value={state.name}
                onChange={e =>
                  update({
                    name: e.target.value,
                    ...(state.slugManual ? {} : { slug: slugify(e.target.value) }),
                  })
                }
                placeholder='Name your agent'
                aria-label='Agent name'
                aria-invalid={visibleErrors.name !== undefined}
                aria-describedby={visibleErrors.name ? 'agent-v2-name-error' : undefined}
                autoFocus
                data-track-category='Claw Agents'
                data-track-name='Create agent v2: name'
                className='-mx-2 rounded-lg bg-transparent px-2 py-0.5 text-2xl font-semibold leading-8 tracking-[-0.3px] text-foreground transition-colors placeholder:text-muted-foreground/60 hover:bg-muted/50 focus:bg-transparent focus:outline-hidden'
              />
              {visibleErrors.name && (
                <p id='agent-v2-name-error' className='text-xs text-destructive'>
                  {visibleErrors.name}
                </p>
              )}
              <textarea
                ref={descriptionRef}
                rows={1}
                value={state.description}
                onChange={e => update({ description: e.target.value })}
                placeholder='Add a one-line description, like "Sums up new support tickets every morning"'
                aria-label='Agent description'
                aria-invalid={visibleErrors.description !== undefined}
                aria-describedby={
                  visibleErrors.description ? 'agent-v2-description-error' : undefined
                }
                data-track-category='Claw Agents'
                data-track-name='Create agent v2: description'
                className='-mx-2 block resize-none overflow-hidden rounded-lg bg-transparent px-2 py-0.5 text-[15px] leading-6 text-foreground/80 transition-colors placeholder:text-muted-foreground hover:bg-muted/50 focus:bg-transparent focus:outline-hidden'
              />
              {visibleErrors.description && (
                <p id='agent-v2-description-error' className='text-xs text-destructive'>
                  {visibleErrors.description}
                </p>
              )}
            </div>
          </div>

          <section
            aria-labelledby='agent-v2-properties'
            className='flex w-full flex-col gap-1 pt-10'
          >
            <h2
              id='agent-v2-properties'
              className='pb-2 text-sm font-medium leading-5 text-foreground'
            >
              Properties
            </h2>

            <PropertyRow
              icon={<AtMark className='size-4' />}
              label='Handle'
              hint='People @mention this handle to ask the agent for help.'
              below={
                visibleErrors.slug && (
                  <p id='agent-v2-slug-error' className='text-xs text-destructive'>
                    {visibleErrors.slug}
                  </p>
                )
              }
            >
              <span className='-ml-2 flex items-center rounded-lg px-2 py-1.5 text-sm leading-5 transition-colors hover:bg-muted/60 focus-within:bg-muted/60'>
                <span aria-hidden className='text-muted-foreground'>
                  @
                </span>
                <AutoWidthInput
                  ref={slugRef}
                  value={slug}
                  onChange={raw => {
                    const next = slugify(raw);
                    update({ slugManual: next.length > 0, slug: next });
                  }}
                  placeholder='agent-handle'
                  aria-label='Agent handle'
                  aria-invalid={visibleErrors.slug !== undefined}
                  aria-describedby={visibleErrors.slug ? 'agent-v2-slug-error' : undefined}
                  className='text-sm leading-5 text-foreground placeholder:text-muted-foreground'
                />
              </span>
              {nameCheck.checking && state.name.trim().length > 0 && (
                <Loader2 className='size-3.5 animate-spin text-muted-foreground' aria-hidden />
              )}
            </PropertyRow>

            {isEdit && (
              <PropertyRow
                icon={<UserDefault className='size-4' />}
                label='Built by'
                hint='The person who made this agent.'
              >
                <span className='text-sm leading-5 text-(--mention-color)'>@{builtBy}</span>
              </PropertyRow>
            )}

            <McpCapabilityRow
              selection={state.tools}
              onSelectionChange={tools =>
                update({ tools: { ...tools, callableAgents: state.tools.callableAgents } })
              }
              suggestContext={{
                systemPrompt: state.systemPrompt,
                description: state.description,
              }}
              showSuggestions={isEdit}
            />

            <BuiltinCapabilityRow
              selection={state.tools}
              onSelectionChange={tools =>
                update({ tools: { ...tools, callableAgents: state.tools.callableAgents } })
              }
              suggestContext={{
                systemPrompt: state.systemPrompt,
                description: state.description,
              }}
              showSuggestions={isEdit}
              {...rowProps('builtin')}
            />

            <SubagentCapabilityRow
              selection={state.tools}
              onSelectionChange={tools =>
                update({ tools: { ...tools, callableAgents: state.tools.callableAgents } })
              }
              suggestContext={{
                systemPrompt: state.systemPrompt,
                description: state.description,
              }}
              showSuggestions={isEdit}
              {...rowProps('subagents')}
            />

            <SkillsCapabilityRow
              selectedIds={state.selectedSkillIds}
              onChange={selectedSkillIds => update({ selectedSkillIds })}
              {...rowProps('skills')}
            />

            <KnowledgeCapabilityRow
              scope={state.selectedKbScope}
              onScopeChange={selectedKbScope => update({ selectedKbScope })}
              grants={state.selectedKbResources}
              onGrantsChange={selectedKbResources => update({ selectedKbResources })}
              {...rowProps('knowledge')}
            />

            {agent && (
              <CallableAgentCapabilityRow
                agentSlug={agent.slug}
                agentOwnerUserId={agent.ownerUserId}
                selected={state.tools.callableAgents}
                onSelectedChange={callableAgents =>
                  update({ tools: { ...state.tools, callableAgents } })
                }
                {...rowProps('agents')}
              />
            )}

            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button
                  type='button'
                  data-track-category='Claw Agents'
                  data-track-name='Create agent v2: add property'
                  className='-ml-2 mt-1 flex w-fit items-center gap-2 rounded-lg px-2 py-1.5 text-sm leading-5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[state=open]:bg-muted'
                >
                  <PlusDefault className='size-4' aria-hidden />
                  {addMoreLabel}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align='start'
                className='w-72 rounded-xl p-1.5'
                onCloseAutoFocus={e => e.preventDefault()}
              >
                {moreProperties.map(({ kind, label, hint, icon }) => (
                  <DropdownMenuItem
                    key={kind}
                    onSelect={() => addKind(kind)}
                    data-track-category='Claw Agents'
                    data-track-name={`Create agent v2: add property ${kind}`}
                    className='items-start gap-2.5 rounded-lg px-2.5 py-2'
                  >
                    <span className='mt-0.5 flex shrink-0 text-muted-foreground' aria-hidden>
                      {icon}
                    </span>
                    <span className='flex flex-col gap-0.5'>
                      <span className='text-sm leading-5 text-foreground'>{label}</span>
                      <span className='text-xs leading-4 text-muted-foreground'>{hint}</span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </section>

          <section className='flex w-full flex-col gap-2 pt-10'>
            <div className='flex min-h-8 items-center gap-3'>
              <label
                htmlFor='agent-v2-prompt'
                className='flex-1 text-sm font-medium leading-5 text-foreground'
              >
                Instructions
              </label>
              {onAskAi && (
                <Button
                  type='button'
                  variant='ghost'
                  size='sm'
                  disabled={busy}
                  onClick={() =>
                    onAskAi(
                      state.systemPrompt.trim()
                        ? 'Improve these instructions, keeping what I wrote'
                        : 'Write the instructions for this agent from what is in the form',
                    )
                  }
                  className='shrink-0 rounded-lg text-muted-foreground'
                  data-track-category='Claw Agents'
                  data-track-name='Create agent v2: write instructions with AI'
                >
                  <Ai01 className='size-4' aria-hidden />
                  {state.systemPrompt.trim() ? 'Improve with Xyne AI' : 'Write with Xyne AI'}
                </Button>
              )}
            </div>

            <textarea
              id='agent-v2-prompt'
              ref={promptRef}
              rows={1}
              value={state.systemPrompt}
              onChange={e => update({ systemPrompt: e.target.value })}
              placeholder={PROMPT_PLACEHOLDER}
              aria-invalid={visibleErrors.systemPrompt !== undefined}
              aria-describedby={visibleErrors.systemPrompt ? 'agent-v2-prompt-error' : undefined}
              style={{ minHeight: PROMPT_MIN_HEIGHT }}
              data-track-category='Claw Agents'
              data-track-name='Create agent v2: prompt'
              className={cn(
                '-mx-2 block resize-none overflow-hidden rounded-lg bg-transparent px-2 py-1.5 text-[15px] leading-7 text-foreground transition-colors duration-500 placeholder:text-muted-foreground hover:bg-muted/40 focus:bg-transparent focus:outline-hidden',
                visibleErrors.systemPrompt && 'bg-destructive/5',
                promptFlash && 'bg-primary/5',
              )}
            />

            {visibleErrors.systemPrompt && (
              <p id='agent-v2-prompt-error' className='text-xs text-destructive'>
                {visibleErrors.systemPrompt}
              </p>
            )}
          </section>

          {createMutation.error && (
            <p className='pt-4 text-sm text-destructive'>{createMutation.error.message}</p>
          )}

          {edited && !hideSubmit && !pageBar && (
            <div className='flex w-full items-center justify-end gap-3 pt-8'>
              <Button
                onClick={handleSubmit}
                disabled={busy || Object.keys(errors).length > 0}
                loading={isEdit ? saveMutation.saving : createMutation.isPending}
                className='rounded-xl'
                data-track-category='Claw Agents'
                data-track-name={`Create agent v2: ${isEdit ? 'save' : 'create'}`}
              >
                {isEdit ? 'Save' : 'Save agent'}
              </Button>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title='Discard this agent?'
        description='It has not been created yet, so what you have entered here will be lost.'
        confirmLabel='Discard'
        danger
        onConfirm={() => void navigate(leavePath)}
      />
    </div>
  );
};

export default ClawAgentCreateV2;
