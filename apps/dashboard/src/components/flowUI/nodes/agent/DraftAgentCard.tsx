import React, { useContext, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Bot, MaximizeTwoArrow, Spinner } from '@xyne/icons';
import type { AgentDraftProps, FlowComponent } from '@xyne/shared';
import { CLAW_AUTH_AGENTS_KEY } from '../../../../hooks/useClawAuthAgents';
import { useFlow, useFlowDraftScope } from '../../FlowContext';
import {
  AuditLine,
  CARD_ICON_BUTTON,
  CARD_PRIMARY_BUTTON,
  CARD_SECONDARY_BUTTON,
  CardActions,
  CardFooter,
  CardHeader,
  CardShell,
  Mention,
  StatusChip,
} from '../cardPrimitives';
import Avatar from '../../../ui/Avatar/Avatar';
import { AgentPreview, InsideAgentPreviewContext } from './AgentPreview';
import { ChatWithAgentButton } from './ChatWithAgentButton';
import { useDraftAgentEditor } from './useDraftAgentEditor';

/**
 * The `agent` artifact's DRAFT variant — an agent an agent proposed, awaiting
 * the requester's decision.
 *
 *   pending  → Decline / Edit / Create Agent in the footer.
 *   created  → Created chip, audit footer.
 *   rejected → Declined chip, audit footer.
 *
 * Laid out to the "Agent Create" frame: a white inset panel carrying the
 * identity (kind + state, name, @slug, description) over a flat footer of
 * controls. The identity here is deliberately INLINE rather than the shared
 * AgentIdentityBlock — that block is the richer profile/preview presentation
 * (blue mention slug, model, capability chips, detail rows), and this frame
 * draws a plainer subset. AgentIdentityBlock still backs the expanded preview,
 * so the detailed view stays in one place.
 *
 * Capability chips are NOT rendered on the card for now (see AgentPreview for
 * the full list). Selection state is still seeded into flow-state below so the
 * server receives the complete capability set on approve — hiding the chips
 * must not silently narrow the grant.
 */
export const DraftAgentCard: React.FC<{ node: FlowComponent; props: AgentDraftProps }> = ({
  node,
  props,
}) => {
  const { state, updateFieldValue, executeAction, conversationId, data } = useFlow();
  const threadConversationId =
    data['surface'] === 'xyne-ai' ? undefined : conversationId || undefined;
  const [pending, setPending] = useState<'approve' | 'reject' | null>(null);
  const [expanded, setExpanded] = useState(false);
  // A copy of this card lives inside its own AgentPreview thread panel; hide the
  // expand control there so it can't open a nested preview.
  const insidePreview = useContext(InsideAgentPreviewContext);
  const queryClient = useQueryClient();
  const inBuilder = useFlowDraftScope() !== null;

  const capabilities = props.agent.capabilities ?? [];
  const decided = props.phase !== 'pending';
  const editor = useDraftAgentEditor(props, node.id);

  // The identity the user last saved in the preview. Equal to props while the
  // draft is untouched (and always, once decided), so the card, the preview and
  // what gets created can never show three different names.
  const agent = { ...props.agent, ...editor.identity };

  useEffect(() => {
    if (state.values[node.id] === undefined) {
      updateFieldValue(node.id, props.selected ?? capabilities.map(c => c.id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  const locked = state.submitting || decided || pending !== null;

  const submit = async (actionId: 'agent-draft-approve' | 'agent-draft-decline'): Promise<void> => {
    if (locked) {
      return;
    }
    setPending(actionId === 'agent-draft-approve' ? 'approve' : 'reject');
    try {
      // Only on a decision that landed. A rejected create (a taken identifier,
      // say) leaves the card live and the reason in a toast, so the preview has
      // to stay open — that is where the fields it names are edited.
      if (!(await executeAction({ type: 'submit', actionId }))) return;
      setExpanded(false);
      if (actionId === 'agent-draft-approve') {
        void queryClient.invalidateQueries({ queryKey: [CLAW_AUTH_AGENTS_KEY] });
      }
    } finally {
      setPending(null);
    }
  };

  const statePill =
    props.phase === 'created' ? (
      <StatusChip label='Created' />
    ) : props.phase === 'rejected' ? (
      <StatusChip label='Declined' tone='rejected' />
    ) : props.phase === 'superseded' ? (
      <StatusChip label='Superseded' tone='muted' />
    ) : (
      <StatusChip label='Draft' tone='muted' />
    );

  // Built as nodes, not a string, so the actor renders as a mention. No decision
  // time — the chin names who decided, not when; the message's own timestamp in
  // the thread already places it.
  const auditNode =
    props.phase === 'superseded' ? (
      <AuditLine>Replaced by a newer draft</AuditLine>
    ) : (
      <div className='flex min-w-0 items-center gap-1.5'>
        {/* Same avatar treatment as the reply tray — the decider is a person, so
          they read as one rather than as a name in prose. */}
        {props.decidedById && (
          <Avatar userId={props.decidedById} size='xs' rounded showActiveStatus={false} />
        )}
        <AuditLine>
          {props.phase === 'created' ? 'Created' : 'Declined'}
          {props.decidedBy && (
            <>
              {' by '}
              <Mention handle={props.decidedBy} />
            </>
          )}
        </AuditLine>
      </div>
    );

  const decidedFooter = (
    <div className='flex w-full items-center justify-between gap-3'>
      {auditNode}
      {props.phase === 'created' && <ChatWithAgentButton slug={props.agent.slug} />}
    </div>
  );

  const approveLabel = pending === 'approve' ? 'Creating…' : 'Create Agent';

  // Footer button shapes from the frame: text-only for the secondary actions, a
  // bordered surface for the primary one.
  const actionControls = (
    <CardActions>
      <button
        type='button'
        onClick={() => void submit('agent-draft-decline')}
        disabled={locked}
        className={CARD_SECONDARY_BUTTON}
        data-track-category='AGENT_ARTIFACT'
        data-track-name='CLICK_DECLINE'
        data-ph-capture-attribute-track-id='agent_draft_decline'
      >
        {pending === 'reject' && <Spinner size={14} className='animate-spin' />}
        {pending === 'reject' ? 'Declining…' : 'Decline'}
      </button>
      <button
        type='button'
        onClick={() => void submit('agent-draft-approve')}
        disabled={locked}
        className={CARD_PRIMARY_BUTTON}
        data-track-category='AGENT_ARTIFACT'
        data-track-name='CLICK_APPROVE'
        data-ph-capture-attribute-track-id='agent_draft_approve'
      >
        {pending === 'approve' && <Spinner size={14} className='animate-spin' />}
        {approveLabel}
      </button>
    </CardActions>
  );

  const headerAction = insidePreview ? undefined : props.phase === 'created' && !inBuilder ? (
    <Link
      to={`/ai/library/agent/${encodeURIComponent(props.agent.slug)}?tab=persona`}
      className='shrink-0 rounded-md px-1.5 py-0.5 text-[13px] leading-5 text-muted-foreground! no-underline! transition-colors hover:bg-accent hover:text-foreground!'
      data-track-category='AGENT_ARTIFACT'
      data-track-name='VIEW_AGENT_FROM_DRAFT_CARD'
    >
      View
    </Link>
  ) : (
    <button
      type='button'
      onClick={(): void => setExpanded(true)}
      aria-label='Expand agent'
      className={CARD_ICON_BUTTON}
      data-track-category='AGENT_ARTIFACT'
      data-track-name='EXPAND_ARTIFACT'
    >
      <MaximizeTwoArrow size={16} className='shrink-0' />
    </button>
  );

  return (
    <CardShell style={node.style}>
      <CardHeader
        className='px-4 py-2.5'
        icon={<Bot size={16} />}
        title={agent.name}
        meta={
          <>
            {statePill}
            <span className='truncate'>@{agent.slug}</span>
          </>
        }
        actions={headerAction}
      />

      {(agent.description || props.note) && (
        <div className='flex min-w-0 flex-col gap-1 px-4 pb-3'>
          {agent.description && (
            <span className='block wrap-break-word text-xs leading-4 text-muted-foreground'>
              {agent.description}
            </span>
          )}
          {props.note && (
            <span className='block wrap-break-word text-xs leading-4 text-muted-foreground'>
              {props.note}
            </span>
          )}
        </div>
      )}

      <CardFooter className='min-h-[45px]'>{decided ? decidedFooter : actionControls}</CardFooter>

      <AgentPreview
        open={expanded}
        onOpenChange={setExpanded}
        agent={agent}
        editor={editor}
        note={props.note}
        statePill={statePill}
        conversationId={threadConversationId}
        footer={decided ? decidedFooter : actionControls}
      />
    </CardShell>
  );
};
