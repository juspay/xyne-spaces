import { Fragment, useState, type ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/Button/index';
import { MultiSelect } from '@/components/ui/MultiSelect';
import { clawAgentDetailKey } from '@/hooks/useClawAgentDetail';
import { useClawResearchAgentOptions } from '@/hooks/useClawResearchAgentOptions';
import { updateClawAgent } from '@/services/claw/clawAuthAgentsService';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  applyBehaviour,
  readBehaviourDraft,
  type BehaviourDraft,
} from '@/services/claw/behaviourConfig';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import {
  MAX_DELEGATIONS_PER_RUN_BOUNDS,
  delegationBudgetOptions,
} from '@/services/claw/delegationBudget';
import {
  reminderBoxes,
  remindersChanged,
  withReminders,
} from '../../../../../../../../../packages/xyne-claw-shared/src/agent-reminders';
import {
  DetailCard,
  DetailLockedNote,
  DetailSection,
  DetailValue,
  ReadOnlyBadge,
} from '../../../shared/primitives/DetailPrimitives';
import {
  BehaviourEditButton,
  BehaviourRow,
  BehaviourSelect,
  BehaviourToggle,
} from './BehaviourRows';
import {
  applyAgentBuildingTool,
  CREATE_AGENT_TOOL,
  readAgentBuilding,
  UPDATE_AGENT_TOOL,
  type AgentBuildingTool,
} from './agentBuildingConfig';
import { ActingOnItsOwnSection, OptimizationsSection } from './ActingOnItsOwn';
import { ClawSealedText } from '@/components/ClawDeviceApproval/ClawDeviceApproval';
import { CONFIG_CHANGED } from '../../../../../../../../../packages/xyne-claw-shared/browser/agent-config';
import { textInput } from '../../../../../../../../../packages/xyne-claw-shared/src/text-refs';
import { BehaviourTextDialog } from './BehaviourTextDialog';
import { StructuredOutputDialog } from './StructuredOutputDialog';
import {
  applySandbox,
  readSandboxDraft,
  useSandboxRepos,
  useSbxGitRepos,
  type SandboxDraft,
} from './sandboxConfig';

const NONE = '__none__';

const LOCK_NOTE = 'Only the owner, a contributor, or an admin can change how this agent behaves.';

export function AgentBehaviourTabV2({
  agent,
  canEdit,
}: {
  agent: Agent;
  canEdit: boolean;
}): ReactElement {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [planPromptOpen, setPlanPromptOpen] = useState(false);

  const { data: repos } = useSandboxRepos();
  const { data: sbxRepos } = useSbxGitRepos();
  const research = useClawResearchAgentOptions();

  const behaviour = readBehaviourDraft(agent.config);
  const sandbox = readSandboxDraft(agent.config);
  const agentBuilding = readAgentBuilding(agent.config, agent.delegationTier);

  const [reminders, setReminders] = useState(behaviour.reminders);
  // The settings the boxes were filled from: someone else's reminders are never saved over.
  const [filledFrom, setFilledFrom] = useState(agent.config);
  const remindersDirty = remindersChanged(agent.config, reminders);

  const persist = async (config: Record<string, unknown>, message: string): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    const previous = agent;
    queryClient.setQueryData(clawAgentDetailKey(agent.slug), { ...agent, config });
    try {
      const updated = await updateClawAgent(agent.slug, { config });
      queryClient.setQueryData(clawAgentDetailKey(agent.slug), updated);
      void queryClient.invalidateQueries({ queryKey: ['claw-auth-agents'] });
      toast.success(message);
      return true;
    } catch (err) {
      queryClient.setQueryData(clawAgentDetailKey(agent.slug), previous);
      toast.error(clawErrorText(err, 'Could not update this agent'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveBehaviour = async (patch: Partial<BehaviourDraft>, message: string): Promise<boolean> =>
    persist(applyBehaviour(agent.config, { ...behaviour, ...patch }), message);

  const setBehaviour = (patch: Partial<BehaviourDraft>, message: string): void => {
    void saveBehaviour(patch, message);
  };

  const setSandbox = (patch: Partial<SandboxDraft>, message: string): void => {
    void persist(applySandbox(agent.config, { ...sandbox, ...patch }), message);
  };

  const answerFromContext = agent.config['answerFromContext'] === true;
  const setAnswerFromContext = (next: boolean): void => {
    const { answerFromContext: _drop, ...rest } = agent.config;
    void persist(next ? { ...rest, answerFromContext: true } : rest, 'Planning updated');
  };

  const setAgentBuildingTool = (tool: AgentBuildingTool, enabled: boolean): void => {
    void persist(applyAgentBuildingTool(agent.config, tool, enabled), 'Agent building updated');
  };

  const lockNote = canEdit ? null : <DetailLockedNote>{LOCK_NOTE}</DetailLockedNote>;
  const badge = canEdit ? {} : { trailing: <ReadOnlyBadge /> };
  const editable = canEdit;
  const busy = saving;

  const delegationOptions = delegationBudgetOptions(behaviour.maxDelegationsPerRun).map(n => ({
    value: String(n),
    label: n === MAX_DELEGATIONS_PER_RUN_BOUNDS.DEFAULT ? `${n} (default)` : String(n),
  }));

  const repoOptions = [
    { value: NONE, label: 'None (agent chooses)' },
    ...(repos ?? []).map(repo => ({ value: repo.key, label: repo.name })),
  ];
  const sbxRepoOptions = (sbxRepos ?? []).map(repo => ({ value: repo.key, label: repo.key }));
  const productOptions = [
    { value: NONE, label: 'None' },
    ...research.products.map(option => ({ value: option.id, label: option.name })),
  ];
  const repositoryOptions = [
    { value: NONE, label: 'None' },
    ...research.repositories.map(option => ({ value: option.id, label: option.name })),
  ];

  return (
    <div className='flex w-full flex-col gap-8'>
      <DetailSection
        label='Constant reminders'
        info='Extra instructions injected on every single turn'
        {...badge}
      >
        <DetailCard>
          {lockNote}
          <div className='flex w-full flex-col gap-3 p-4'>
            <label
              htmlFor='behaviour-reminders'
              className='text-sm font-medium leading-[1.2] tracking-[-0.1px] text-foreground'
            >
              Description
            </label>
            {reminders.map((reminder, i) => (
              <Fragment key={reminder.id}>
                <ClawSealedText value={reminder.content} />
                <textarea
                  id={i === 0 ? 'behaviour-reminders' : undefined}
                  {...textInput(reminder.content, !editable)}
                  onChange={e =>
                    setReminders(list =>
                      list.map(r => (r.id === reminder.id ? { ...r, content: e.target.value } : r)),
                    )
                  }
                  placeholder="eg. Always respond in the user's language"
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: reminders'
                  className='h-[86px] w-full resize-y rounded-2xl border border-border bg-card p-4 text-sm leading-5 text-foreground placeholder:text-muted-foreground read-only:opacity-70 focus:outline-hidden focus:ring-1 focus:ring-ring'
                />
              </Fragment>
            ))}
            {editable && remindersDirty && (
              <div className='flex items-center justify-end gap-3'>
                <Button
                  variant='ghost'
                  onClick={() => {
                    setReminders(behaviour.reminders);
                    setFilledFrom(agent.config);
                  }}
                  disabled={busy}
                  className='h-auto rounded-xl px-3 py-2 text-sm'
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: discard reminders'
                >
                  Discard
                </Button>
                <Button
                  onClick={() => {
                    if (remindersChanged(filledFrom, behaviour.reminders)) {
                      toast.error(CONFIG_CHANGED);
                      return;
                    }
                    void saveBehaviour({ reminders }, 'Reminders updated').then(ok => {
                      if (!ok) return;
                      const saved = withReminders(agent.config, reminders);
                      setReminders(reminderBoxes(saved));
                      setFilledFrom(saved);
                    });
                  }}
                  loading={busy}
                  className='h-auto rounded-xl bg-foreground px-3 py-2 text-sm text-background hover:bg-foreground/90'
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: save reminders'
                >
                  Save
                </Button>
              </div>
            )}
          </div>
        </DetailCard>
      </DetailSection>

      <DetailSection label='Sandbox' info='Which code this agent can reach' {...badge}>
        <DetailCard>
          {lockNote}
          <BehaviourRow
            title='Sandbox repository'
            hint="Pin this agent to one repo setup so a run can't pick the wrong one."
          >
            <BehaviourSelect
              value={sandbox.sandboxRepo || NONE}
              options={repoOptions}
              editable={editable}
              disabled={busy}
              label='Sandbox repository'
              trackName='Agent detail v2: set sandbox repo'
              onChange={next =>
                setSandbox({ sandboxRepo: next === NONE ? '' : next }, 'Sandbox repository updated')
              }
            />
          </BehaviourRow>

          <BehaviourRow
            title='Read-only multi-repo sandbox'
            hint='Grep across every cloned repo with no per-project clone. Mutating tools are stripped, so this suits agents that only read code. Different from Answer from context, which is about tools, not code.'
          >
            <BehaviourToggle
              checked={sandbox.forceReadOnlySandbox}
              editable={editable}
              disabled={busy}
              label='Read-only multi-repo sandbox'
              trackName='Agent detail v2: toggle read-only sandbox'
              onChange={next => setSandbox({ forceReadOnlySandbox: next }, 'Sandbox mode updated')}
            />
          </BehaviourRow>

          {sandbox.forceReadOnlySandbox && (
            <BehaviourRow
              title='Repo focus'
              hint='Tell the read-only sandbox which repos matter for this agent. Advisory: every repo stays on disk. Leave empty for all.'
            >
              {editable ? (
                <MultiSelect
                  options={sbxRepoOptions}
                  selectedValues={sandbox.sbxGitRepos}
                  onChange={next => setSandbox({ sbxGitRepos: next }, 'Repo focus updated')}
                  placeholder='All repos'
                  disabled={busy}
                  className='w-64'
                />
              ) : (
                <DetailValue>
                  {sandbox.sbxGitRepos.length ? sandbox.sbxGitRepos.join(', ') : 'All repos'}
                </DetailValue>
              )}
            </BehaviourRow>
          )}

          <BehaviourRow
            title='Writable sandbox for automations'
            hint='Let automation and scheduled runs edit, build and push code. At most 3 of these runs go at once; the rest wait their turn.'
          >
            <BehaviourToggle
              checked={sandbox.allowWriteInReadOnlyJob}
              editable={editable}
              disabled={busy || sandbox.forceReadOnlySandbox}
              label='Writable sandbox for automations'
              trackName='Agent detail v2: toggle writable automation sandbox'
              onChange={next =>
                setSandbox({ allowWriteInReadOnlyJob: next }, 'Automation sandbox access updated')
              }
            />
          </BehaviourRow>

          <BehaviourRow
            title='Post live preview link'
            hint='Post a message with the browser, code and terminal links in the thread when a sandbox starts. Turn off to keep busy threads readable.'
          >
            <BehaviourToggle
              checked={!sandbox.hideLivePreview}
              editable={editable}
              disabled={busy}
              label='Post live preview link'
              trackName='Agent detail v2: toggle live preview message'
              onChange={next => setSandbox({ hideLivePreview: !next }, 'Live preview updated')}
            />
          </BehaviourRow>

          <BehaviourRow
            title='Research product'
            hint='Used by query-codebase and review-pull-request. Takes priority over the repository below.'
          >
            <BehaviourSelect
              value={sandbox.researchProductId || NONE}
              options={productOptions}
              editable={editable}
              disabled={busy}
              label='Research product'
              trackName='Agent detail v2: set research product'
              onChange={next =>
                setSandbox(
                  { researchProductId: next === NONE ? '' : next },
                  'Research product updated',
                )
              }
            />
          </BehaviourRow>

          <BehaviourRow
            title='Research repository'
            hint='Used for code research when no product is pinned.'
            last
          >
            <BehaviourSelect
              value={sandbox.researchRepositoryId || NONE}
              options={repositoryOptions}
              editable={editable}
              disabled={busy}
              label='Research repository'
              trackName='Agent detail v2: set research repository'
              onChange={next =>
                setSandbox(
                  { researchRepositoryId: next === NONE ? '' : next },
                  'Research repository updated',
                )
              }
            />
          </BehaviourRow>
        </DetailCard>
      </DetailSection>

      <DetailSection label='Autonomy' info='How far the agent runs on its own' {...badge}>
        <DetailCard>
          {lockNote}
          <BehaviourRow
            title='Suggest goals'
            hint='Let this agent propose an autonomous run. At the end of a multi-step plan the user gets a one-click button to take the work to completion.'
          >
            <BehaviourToggle
              checked={behaviour.suggestGoal}
              editable={editable}
              disabled={busy}
              label='Suggest goals'
              trackName='Agent detail v2: toggle suggest goals'
              onChange={next => setBehaviour({ suggestGoal: next }, 'Autonomy updated')}
            />
          </BehaviourRow>

          <BehaviourRow
            title='Always goal'
            hint='Run every message as an autonomous loop. Only for agents purpose-built for it — users can type /stop to cancel mid-run.'
            last
          >
            <BehaviourToggle
              checked={behaviour.autoGoal}
              editable={editable}
              disabled={busy}
              label='Always goal'
              trackName='Agent detail v2: toggle always goal'
              onChange={next => setBehaviour({ autoGoal: next }, 'Autonomy updated')}
            />
          </BehaviourRow>
        </DetailCard>
      </DetailSection>

      <ActingOnItsOwnSection
        agent={agent}
        editable={editable}
        busy={busy}
        persist={persist}
        lockNote={lockNote}
        readOnly={!canEdit}
      />

      <DetailSection
        label='Planning'
        info='Whether the agent plans first, keeps a checklist, and how far one run may go'
        {...badge}
      >
        <DetailCard>
          {lockNote}
          <BehaviourRow
            title='Plan mode'
            hint='For multi-step requests, propose a plan and wait for approval before doing the work. One-step asks still run straight away.'
          >
            {editable && behaviour.planMode && (
              <BehaviourEditButton
                label='Edit plan-mode prompt'
                trackName='Agent detail v2: edit plan mode prompt'
                disabled={busy}
                onClick={() => setPlanPromptOpen(true)}
              />
            )}
            <BehaviourToggle
              checked={behaviour.planMode}
              editable={editable}
              disabled={busy}
              label='Plan mode'
              trackName='Agent detail v2: toggle plan mode'
              onChange={next => setBehaviour({ planMode: next }, 'Planning updated')}
            />
          </BehaviourRow>

          <BehaviourRow
            title='Plan tracking'
            hint='Give the agent checklist tools and have it plan before it starts. Turn off for agents that answer in a single message.'
          >
            <BehaviourToggle
              checked={behaviour.planTracking}
              editable={editable}
              disabled={busy}
              label='Plan tracking'
              trackName='Agent detail v2: toggle plan tracking'
              onChange={next => setBehaviour({ planTracking: next }, 'Planning updated')}
            />
          </BehaviourRow>

          <BehaviourRow
            title='Post TODOs to Spaces'
            hint="Show the agent's checklist as a live card in the thread while it works. Off hides the card; the agent still tracks its steps."
          >
            <BehaviourToggle
              checked={behaviour.postTodos}
              editable={editable}
              disabled={busy}
              label='Post TODOs to Spaces'
              trackName='Agent detail v2: toggle post todos'
              onChange={next => setBehaviour({ postTodos: next }, 'Planning updated')}
            />
          </BehaviourRow>

          <BehaviourRow
            title='Delegation budget'
            hint='How many other agents this agent may hand work to in one run. Raise it for orchestrators that fan out.'
            last
          >
            <BehaviourSelect
              value={String(behaviour.maxDelegationsPerRun)}
              options={delegationOptions}
              editable={editable}
              disabled={busy}
              label='Delegation budget'
              trackName='Agent detail v2: set delegation budget'
              onChange={next =>
                setBehaviour({ maxDelegationsPerRun: Number(next) }, 'Delegation budget updated')
              }
            />
          </BehaviourRow>

          <BehaviourRow
            title='Answer from context'
            hint='Search the workspace and knowledge base first, then answer once with no tools and no follow-up turns. Suits quick-answer surfaces. Unlike the read-only sandbox, it limits how the agent works, not which code it sees.'
            last
          >
            <BehaviourToggle
              checked={answerFromContext}
              editable={editable}
              disabled={busy}
              label='Answer from context'
              trackName='Agent detail v2: toggle answer from context'
              onChange={setAnswerFromContext}
            />
          </BehaviourRow>
        </DetailCard>
      </DetailSection>

      <DetailSection
        label='Agent building'
        info='Whether this agent can draft and change agents'
        {...badge}
      >
        <DetailCard>
          {lockNote}
          {agentBuilding.allTools && (
            <p className='border-b border-border px-4 py-3 text-xs leading-4 text-muted-foreground'>
              This orchestrator has no tools selected, so it can already use every tool. Select
              tools in the Tools tab to control these one by one.
            </p>
          )}
          <BehaviourRow
            title='Create agents'
            hint='Let this agent draft new agents. Each draft is posted as a card, and nothing is created until someone approves it.'
          >
            <BehaviourToggle
              checked={agentBuilding.create}
              editable={editable}
              disabled={busy || agentBuilding.allTools}
              label='Create agents'
              trackName='Agent detail v2: toggle create agents'
              onChange={next => setAgentBuildingTool(CREATE_AGENT_TOOL, next)}
            />
          </BehaviourRow>

          <BehaviourRow
            title='Update agents'
            hint='Let this agent propose changes to existing agents. Each change is posted as a card, and nothing changes until someone approves it.'
            last
          >
            <BehaviourToggle
              checked={agentBuilding.update}
              editable={editable}
              disabled={busy || agentBuilding.allTools}
              label='Update agents'
              trackName='Agent detail v2: toggle update agents'
              onChange={next => setAgentBuildingTool(UPDATE_AGENT_TOOL, next)}
            />
          </BehaviourRow>
        </DetailCard>
      </DetailSection>

      <DetailSection label='Verification' info='Checks run before the agent replies' {...badge}>
        <DetailCard>
          {lockNote}
          <BehaviourRow
            title='Verify responses'
            hint='Check factual claims against the gathered tool results before replying. Adds one model call per response.'
          >
            {editable && behaviour.verifyResponses && (
              <BehaviourEditButton
                label='Edit delivery criteria'
                trackName='Agent detail v2: edit verify criteria'
                disabled={busy}
                onClick={() => setCriteriaOpen(true)}
              />
            )}
            <BehaviourToggle
              checked={behaviour.verifyResponses}
              editable={editable}
              disabled={busy}
              label='Verify responses'
              trackName='Agent detail v2: toggle verify responses'
              onChange={next => setBehaviour({ verifyResponses: next }, 'Verification updated')}
            />
          </BehaviourRow>

          <BehaviourRow
            title='Enforce citations'
            hint='Nudge the agent to rewrite with inline citations when it used citeable sources but cited none. No extra model call.'
          >
            <BehaviourToggle
              checked={behaviour.citationReflection}
              editable={editable}
              disabled={busy}
              label='Enforce citations'
              trackName='Agent detail v2: toggle enforce citations'
              onChange={next => setBehaviour({ citationReflection: next }, 'Verification updated')}
            />
          </BehaviourRow>

          <BehaviourRow
            title='Auto-cite all tools'
            hint='Inject citation tokens into every tool result so any output can be cited back to its source.'
            last
          >
            <BehaviourToggle
              checked={behaviour.autoToolCitations}
              editable={editable}
              disabled={busy}
              label='Auto-cite all tools'
              trackName='Agent detail v2: toggle auto-cite tools'
              onChange={next => setBehaviour({ autoToolCitations: next }, 'Verification updated')}
            />
          </BehaviourRow>
        </DetailCard>
      </DetailSection>

      <DetailSection label='Output' info='Shape of the final answer' {...badge}>
        <DetailCard>
          {lockNote}
          <BehaviourRow
            title='Structured output'
            hint='Force the final answer into a fixed format. The agent still works normally — only the answer is constrained.'
            last
          >
            {editable && behaviour.outputFormatEnabled && (
              <BehaviourEditButton
                label='Edit output format'
                trackName='Agent detail v2: edit structured output'
                disabled={busy}
                onClick={() => setOutputOpen(true)}
              />
            )}
            <BehaviourToggle
              checked={behaviour.outputFormatEnabled}
              editable={editable}
              disabled={busy}
              label='Structured output'
              trackName='Agent detail v2: toggle structured output'
              onChange={next => {
                // Turning it on needs a schema, so the dialog collects one first.
                if (next) setOutputOpen(true);
                else setBehaviour({ outputFormatEnabled: false }, 'Structured output turned off');
              }}
            />
          </BehaviourRow>
        </DetailCard>
      </DetailSection>

      <OptimizationsSection agent={agent} editable={editable} busy={busy} persist={persist} />

      {busy && (
        <span className='flex items-center gap-2 text-xs font-normal leading-4 text-muted-foreground'>
          <Loader2 className='size-3.5 animate-spin' aria-hidden />
          Saving…
        </span>
      )}

      <BehaviourTextDialog
        open={criteriaOpen}
        onOpenChange={setCriteriaOpen}
        title='Delivery criteria'
        description='Extra conditions the verifier checks before an answer is delivered.'
        label='Criteria'
        placeholder='eg. Every number must come from a tool result, never from memory.'
        testId='verify-criteria-dialog'
        value={behaviour.verifyResponseCriteria}
        saving={busy}
        onSave={next => {
          void saveBehaviour({ verifyResponseCriteria: next }, 'Delivery criteria updated').then(
            ok => {
              if (ok) setCriteriaOpen(false);
            },
          );
        }}
      />

      <BehaviourTextDialog
        open={planPromptOpen}
        onOpenChange={setPlanPromptOpen}
        title='Plan-mode prompt'
        description='How the agent scopes a plan. The propose-then-approve step always applies, whatever this says.'
        label='Prompt'
        placeholder='Describe how the agent should plan.'
        hint='Leave it as the default to use the built-in prompt.'
        testId='plan-mode-prompt-dialog'
        value={behaviour.planModePrompt}
        saving={busy}
        onSave={next => {
          void saveBehaviour({ planModePrompt: next }, 'Plan-mode prompt updated').then(ok => {
            if (ok) setPlanPromptOpen(false);
          });
        }}
      />

      <StructuredOutputDialog
        open={outputOpen}
        onOpenChange={setOutputOpen}
        behaviour={behaviour}
        saving={busy}
        onSave={next => {
          void saveBehaviour(next, 'Structured output updated').then(ok => {
            if (ok) setOutputOpen(false);
          });
        }}
      />
    </div>
  );
}
