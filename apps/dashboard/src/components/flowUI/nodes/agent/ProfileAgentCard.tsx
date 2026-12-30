import React, { useContext } from 'react';
import { Link } from 'react-router-dom';
import { Bot } from '@xyne/icons';
import type { AgentProfileProps, FlowComponent } from '@xyne/shared';
import {
  AuditLine,
  CardFooter,
  CardHeader,
  CardShell,
  Mention,
  StatusChip,
} from '../cardPrimitives';
import Avatar from '../../../ui/Avatar/Avatar';
import { ChatWithAgentButton } from './ChatWithAgentButton';
import { InsideAgentPreviewContext } from './AgentPreview';

/**
 * The `agent` artifact's PROFILE variant — a live agent described back to the
 * user ("what can this agent do?", "which agents review PRs?"). Read-only: no
 * capability selection and no decision controls.
 *
 * Presentation is a deliberate mirror of DraftAgentCard's created phase — same
 * inset panel and chin — so a listed agent and one the
 * user just created are visibly the same object. The two stay separate
 * components because the draft card is stateful and actionable (flow-state,
 * approve/decline) while this one is not; only the chrome is shared.
 *
 * View opens the agent's detail page rather than a preview dialog: the page
 * shows persona, tools and keys in full, which the dialog only summarised.
 */
export const ProfileAgentCard: React.FC<{ node: FlowComponent; props: AgentProfileProps }> = ({
  node,
  props,
}) => {
  const insidePreview = useContext(InsideAgentPreviewContext);

  const statePill = <StatusChip label='Created' />;

  const auditNode = (
    <div className='flex min-w-0 items-center gap-1.5'>
      {props.agent.ownedById && (
        <Avatar userId={props.agent.ownedById} size='xs' rounded showActiveStatus={false} />
      )}
      <AuditLine>
        {props.agent.ownedBy ? (
          <>
            {'Created by '}
            <Mention handle={props.agent.ownedBy} />
          </>
        ) : props.agent.scope === 'global' ? (
          'Global agent'
        ) : (
          'No owner'
        )}
      </AuditLine>
    </div>
  );

  const footerNode = (
    <div className='flex w-full items-center justify-between gap-3'>
      {auditNode}
      <ChatWithAgentButton slug={props.agent.slug} />
    </div>
  );

  return (
    <CardShell style={node.style}>
      <CardHeader
        className='px-4 py-2.5'
        icon={<Bot size={16} />}
        title={props.agent.name}
        meta={
          <>
            {statePill}
            <span className='truncate'>@{props.agent.slug}</span>
          </>
        }
        actions={
          insidePreview ? undefined : (
            <Link
              to={`/ai/library/agent/${encodeURIComponent(props.agent.slug)}?tab=persona`}
              className='shrink-0 rounded-md px-1.5 py-0.5 text-[13px] leading-5 text-muted-foreground! no-underline! transition-colors hover:bg-accent hover:text-foreground!'
              data-track-category='AGENT_ARTIFACT'
              data-track-name='VIEW_AGENT_FROM_CARD'
            >
              View
            </Link>
          )
        }
      />

      {props.agent.description && (
        <div className='px-4 pb-3'>
          <span className='block wrap-break-word text-xs leading-4 text-muted-foreground'>
            {props.agent.description}
          </span>
        </div>
      )}

      <CardFooter className='min-h-[45px]'>{footerNode}</CardFooter>
    </CardShell>
  );
};
