import { ReactElement, useMemo, useState } from 'react';
import { useZero } from '../../../hooks/useZero';
import { CreateTicketModal } from '../CreateTicketModal/CreateTicketModal';
import { mutators } from '../../../zero/mutators';
import { queries } from '../../../zero/queries';
import { v4 as uuidv4 } from 'uuid';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { toast } from 'sonner';
import { SubTicketGatingDialog } from '../Dependencies/SubTicketGatingDialog';
import { useDependenciesEnabled } from '../../../hooks/useDependencyState';

interface SubTicketModalProps {
  isOpen: boolean;
  onClose: () => void;
  ticketId: string;
  conversationId: string;
  sourceMessageId?: string;
  initialTitle?: string;
  initialDescription?: string;
  /** Receives the created ticket, after the sub-ticket mapping is wired. */
  onSuccess?: (createdTicket: { id: string; xyneId?: string | undefined }) => void;
  /** Which surface opened the sub-ticket form; defaults to the modal itself. */
  trackSource?: string;
}

type InitialAssignee = { type: 'assigneeTo' | 'userGroup'; value: string } | null;

export const SubTicketModal = ({
  isOpen,
  onClose,
  ticketId,
  conversationId,
  sourceMessageId,
  initialTitle,
  initialDescription,
  onSuccess,
  trackSource = 'sub_ticket_modal',
}: SubTicketModalProps): ReactElement | null => {
  const zero = useZero();
  const dependenciesEnabled = useDependenciesEnabled();
  // The mapping to ask about once the server has it; outlives the modal, which closes on create.
  const [gatingMappingId, setGatingMappingId] = useState<string | null>(null);

  // Get ticket info to pass to CreateTicketModal
  const [ticket] = useCachedQuery(queries.ticketByIdV2({ ticketId }));

  // A sub-ticket inherits the parent's assignee, falling back to its user group.
  const initialAssignee = useMemo<InitialAssignee>(() => {
    if (ticket?.assignedTo) return { type: 'assigneeTo', value: ticket.assignedTo };
    if (ticket?.userGroupId) return { type: 'userGroup', value: ticket.userGroupId };
    return null;
  }, [ticket?.assignedTo, ticket?.userGroupId]);

  // Zero stores eta as epoch ms; CreateTicketModal expects a Date.
  const initialEta = useMemo(() => (ticket?.eta ? new Date(ticket.eta) : null), [ticket?.eta]);

  const initialTags = useMemo(
    () => ticket?.tagMappings?.map(tag => tag.tagName).filter(Boolean) ?? [],
    [ticket?.tagMappings],
  );

  // CreateTicketModal reads its initial values once on mount, so hold off until
  // the parent ticket has loaded — otherwise the prefill silently comes up empty.
  const modal =
    !isOpen || !ticket ? null : (
      <CreateTicketModal
        isOpen={isOpen}
        onClose={onClose}
        channelId={ticket.conversation?.channelId || ''}
        projectId={ticket.projectId || ''}
        selectedBoardId={ticket.boardId}
        initialAssignee={initialAssignee}
        initialEta={initialEta}
        initialPriority={ticket.priority}
        initialTags={initialTags}
        isFromSubTicket={true}
        trackSource={trackSource}
        {...(sourceMessageId && { sourceMessageId })}
        {...(initialTitle && { initialTitle })}
        {...(initialDescription && { initialDescription })}
        parentTicketId={ticketId}
        onTicketCreated={createdTicket => {
          // Create SubTicket and mapping using Zero mutators
          const subTicketId = uuidv4();
          const mappingId = uuidv4();
          const timestamp = Date.now();

          const created = zero.mutate(
            mutators.subTicket.create({
              title: createdTicket.xyneId || 'Subticket',
              description: undefined,
              ticketId: ticketId,
              conversationId: conversationId,
              subTicketId,
              mappingId,
              timestamp,
              subTicketXyneId: createdTicket.xyneId,
            }),
          );
          void created.server
            .then(result => {
              if (result.type === 'error') {
                toast.error(result.error.message || 'Failed to create sub-ticket');
              }
            })
            .catch((error: unknown) => {
              toast.error(error instanceof Error ? error.message : 'Failed to create sub-ticket');
            });

          // Update subticket with mappedTicketId
          const linked = zero.mutate(
            mutators.subTicket.update({
              subTicketId,
              mappedTicketId: createdTicket.id,
              conversationId: createdTicket.conversationId,
              timestamp,
            }),
          );

          // The gate is saved by the server API, which needs the mapping and its mapped ticket to
          // exist there, so ask only once both writes have landed.
          if (dependenciesEnabled) {
            void Promise.all([created.server, linked.server])
              .then(([createdResult, linkedResult]) => {
                if (createdResult.type !== 'error' && linkedResult.type !== 'error') {
                  setGatingMappingId(mappingId);
                }
              })
              .catch(() => undefined);
          }

          onClose();
          onSuccess?.(createdTicket);
        }}
      />
    );

  return (
    <>
      {modal}
      <SubTicketGatingDialog
        mappingId={gatingMappingId}
        parentBoardId={ticket?.boardId ?? ''}
        onClose={() => setGatingMappingId(null)}
      />
    </>
  );
};
