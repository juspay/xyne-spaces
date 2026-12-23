import { TextWithPiiChips } from '../../ui/PiiChip';
import { ReactElement, ReactNode, useMemo, useState } from 'react';
import { Archive } from 'lucide-react';
import {
  SwapArrowVertical as ArrowUpDown,
  KanbanBoard as SquareKanban,
  ChevronRight,
} from '@xyne/icons';
import {
  Activity,
  CalendarDefault as Calendar,
  CheckTickCircle as CircleCheck,
  FileText,
  Tag,
  Merge as GitMerge,
  EnvelopeDefault as Mail,
} from '@xyne/icons';
import {
  ActivityType,
  TicketReferenceRelation,
  type TicketActivity as TicketActivityType,
  type User,
  type UserGroup,
  type PRActivityValue,
  type ReferenceTicketActivityValue,
  type SubticketActivityValue,
  type BaseActivityValue,
  type EtaAutoRecomputedActivityValue,
  type EtaManuallyUpdatedActivityValue,
  type EtaRiskDetectedActivityValue,
  type EtaRiskAcknowledgedActivityValue,
  type EtaRiskReopenedActivityValue,
  type EtaRiskResolvedActivityValue,
} from '@xyne/shared';
import { formatReferenceLabel } from '../../../hooks/useTicketReferences';
import { formatDistanceToNow, format } from 'date-fns';
import { Tooltip } from '../../ui/Tooltip/Tooltip';
import { DetailToggle } from '../TicketDetails/DetailSection';
import { cn } from '../../../utils/classNames';
import { TicketPriorityIcon } from '../../../assets/icons';
import { TicketStatusIcon } from '../../../assets/icons';
import SmallUserAvatar from '../../UserAvatar/SmallUserAvatar';
import { formatPRActivityParts, readActivityValue } from '../../../utils/activityFormatter';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { queries } from '../../../zero/queries';
import { getUserDisplayName } from '../../../utils/userDisplayName';
import { formatWaited } from '../../../utils/dateUtils';
import { FormSubmissionBlock, matchFormVisit, type StageVisitFormValues } from './formSubmission';

interface TicketActivityProps {
  activities: TicketActivityType[] | undefined;
  users: User[] | undefined;
  boards?: { id: string; name: string }[];
  userGroups: UserGroup[] | undefined;
  stageVisitFormValues?: StageVisitFormValues[];
  /** FLOW form values are scoped by planNodeId rather than a persisted stage id. */
  flowFormContextId?: string;
}

/**
 * Combined activity value type for all activity types.
 * Derived from imported types in @xyne/shared to avoid redundancy.
 * All fields are optional for safe access across different activity types.
 */
type ActivityValue = Partial<
  BaseActivityValue &
    PRActivityValue &
    ReferenceTicketActivityValue &
    SubticketActivityValue & {
      fieldName?: string;
      contextName?: string;
      /** A text field's change (CUSTOM_FIELD rows carry no text). */
      change?: 'set' | 'updated' | 'cleared';
      reason?: string;
      stageName?: string;
      prompt?: string;
      confirmationText?: string;
      stepTitle?: string;
      oldFilename?: string;
      newFilename?: string;
      emailType?: string;
      rating?: string;
      score?: number | null;
      isAutomation?: boolean;
      isAiClassification?: boolean;
      autoAssigned?: boolean;
      waitedMs?: number;
      overLimit?: boolean;
    }
>;

type SortOrder = 'newest' | 'oldest';

/** Activity text may hold hidden values (an old or new title, a field value): show them as chips. */
const withPiiChips = (value: ReactNode): ReactNode =>
  typeof value === 'string' ? <TextWithPiiChips text={value} /> : value;

const isPotentialAttachmentId = (value: string): boolean =>
  /^c[a-z0-9]{20,}$/i.test(value) ||
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const formatTimestamp = (timestamp: number | Date): string => {
  try {
    const date = typeof timestamp === 'number' ? new Date(timestamp) : timestamp;
    return formatDistanceToNow(date, { addSuffix: true });
  } catch {
    return 'Unknown time';
  }
};

// Full, exact timestamp shown in the hover tooltip or when exact time is enabled.
const formatExactTimestamp = (timestamp: number | Date): string => {
  try {
    const date = typeof timestamp === 'number' ? new Date(timestamp) : timestamp;
    return format(date, "MMM d, yyyy 'at' h:mm:ss a");
  } catch {
    return '';
  }
};

export const getActivityDescription = (
  activity: TicketActivityType,
  users: User[] | undefined,
  boards?: { id: string; name: string }[],
  userGroups?: UserGroup[],
  customFieldAttachmentFilenameById?: ReadonlyMap<string, string>,
): { description: string; details: ReactNode; hideActorName?: boolean } => {
  const value = readActivityValue<ActivityValue>(activity.value);
  const referenceTitle =
    value?.targetTicketTitle || value?.targetTicketXyneId || value?.targetTicketId || 'ticket';

  switch (activity.activityType) {
    case ActivityType.TITLE:
      // New TITLE activities carry no text (the title is encrypted); older rows still have old / new.
      return {
        description: 'updated title',
        details:
          value?.oldValue || value?.newValue ? (
            <>
              from <span className='font-semibold'>{withPiiChips(value?.oldValue || '')}</span> to{' '}
              <span className='font-semibold'>{withPiiChips(value?.newValue || '')}</span>
            </>
          ) : (
            ''
          ),
      };

    case ActivityType.DESCRIPTION:
      return {
        description: 'updated description',
        details: '',
      };

    case ActivityType.STATUS:
    case ActivityType.STAGE_NAME:
      if (value?.field === 'stageName') {
        return {
          description: 'moved ticket',
          details: (
            <>
              from <span className='font-semibold'>{value?.oldValue || ''}</span> to{' '}
              <span className='font-semibold'>{value?.newValue || ''}</span>
            </>
          ),
        };
      }
      return {
        description: 'changed status',
        details: (
          <>
            from <span className='font-semibold'>{value?.oldValue || ''}</span> to{' '}
            <span className='font-semibold'>{value?.newValue || ''}</span>
          </>
        ),
      };

    case ActivityType.PR_REVIEWER: {
      const newUser = users?.find(u => u.id === value?.newValue);
      const updatedByUser = users?.find(u => u.id === activity.updatedBy);

      return updatedByUser?.id === value?.newValue
        ? {
            description: 'self-assigned as PR Reviewer',
            details: '',
          }
        : {
            description: 'assigned PR Reviewer',
            details: (
              <span className='font-semibold'>{getUserDisplayName(newUser) || 'Unassigned'}</span>
            ),
          };
    }

    case ActivityType.QA: {
      const oldUser = users?.find(u => u.id === value?.oldValue);
      const newUser = users?.find(u => u.id === value?.newValue);
      const updatedByUser = users?.find(u => u.id === activity.updatedBy);

      return updatedByUser?.id === value?.newValue
        ? {
            description: 'self-assigned as QA',
            details: '',
          }
        : {
            description: 'assigned QA',
            details: value?.oldValue ? (
              <>
                from{' '}
                <span className='font-semibold'>{getUserDisplayName(oldUser) || 'Unassigned'}</span>{' '}
                to{' '}
                <span className='font-semibold'>{getUserDisplayName(newUser) || 'Unassigned'}</span>
              </>
            ) : (
              <span className='font-semibold'>{getUserDisplayName(newUser) || 'Unassigned'}</span>
            ),
          };
    }

    case ActivityType.ASSIGNED_TO: {
      const oldUser = users?.find(u => u.id === value?.oldValue);
      const newUser = users?.find(u => u.id === value?.newValue);
      const updatedByUser = users?.find(u => u.id === activity.updatedBy);

      // Auto-assigned by the system (email classification worker). The first two come
      // from ingestion; 'Auto-assign retry' comes from the desk's manual retry.
      const isAutoAssigned =
        value?.autoAssigned === true ||
        value?.reason === 'AI classification' ||
        value?.reason === 'Default channel group' ||
        value?.reason === 'Auto-assign retry';
      if (isAutoAssigned) {
        const waited = formatWaited(value?.waitedMs ?? 0);
        return {
          description: 'Auto-assigned',
          details: (
            <>
              to{' '}
              <span className='font-semibold'>{getUserDisplayName(newUser) || 'Unassigned'}</span>
              {(value?.waitedMs ?? 0) >= 60_000 && ` from the queue · waited ${waited}`}
              {value?.overLimit && ' · over the workload limit'}
            </>
          ),
          hideActorName: true,
        };
      }

      return updatedByUser?.id === value?.newValue
        ? {
            description: 'self-assigned the ticket',
            details: '',
          }
        : {
            description: 'changed assignment',
            details: (
              <>
                from{' '}
                <span className='font-semibold'>{getUserDisplayName(oldUser) || 'Unassigned'}</span>{' '}
                to{' '}
                <span className='font-semibold'>{getUserDisplayName(newUser) || 'Unassigned'}</span>
              </>
            ),
          };
    }

    case ActivityType.TICKET_TYPE:
      return {
        description: 'changed ticket type',
        details: (
          <>
            from <span className='font-semibold'>{value?.oldValue || 'none'}</span> to{' '}
            <span className='font-semibold'>{value?.newValue || 'none'}</span>
          </>
        ),
      };

    case ActivityType.PRIORITY: {
      const isAiPriority = value?.reason === 'AI priority classification';
      return {
        description: isAiPriority ? 'Auto-assigned priority' : 'changed priority',
        details: (
          <>
            from <span className='font-semibold'>{value?.oldValue || ''}</span> to{' '}
            <span className='font-semibold'>{value?.newValue || ''}</span>
          </>
        ),
        hideActorName: isAiPriority,
      };
    }

    case ActivityType.ETA:
      return {
        description: 'changed due date',
        details: (
          <>
            from{' '}
            <span className='font-semibold'>
              {value?.oldValue ? new Date(value.oldValue).toLocaleDateString() : 'none'}
            </span>{' '}
            to{' '}
            <span className='font-semibold'>
              {value?.newValue ? new Date(value.newValue).toLocaleDateString() : 'none'}
            </span>
          </>
        ),
      };

    case ActivityType.STAGE_ETA:
      return {
        description: `updated stage deadline`,
        details: (
          <>
            from{' '}
            <span className='font-semibold'>
              {value?.oldValue ? new Date(value.oldValue).toLocaleDateString() : 'none'}
            </span>{' '}
            to{' '}
            <span className='font-semibold'>
              {value?.newValue ? new Date(value.newValue).toLocaleDateString() : 'none'}
            </span>
          </>
        ),
      };

    case ActivityType.ETA_AUTO_RECOMPUTED: {
      const v = activity.value as EtaAutoRecomputedActivityValue | null;
      return {
        description: 'automatically extended due date',
        details: (
          <>
            from{' '}
            <span className='font-semibold'>
              {v?.oldEta ? new Date(v.oldEta).toLocaleDateString() : 'none'}
            </span>{' '}
            to{' '}
            <span className='font-semibold'>
              {v?.finalEta ? new Date(v.finalEta).toLocaleDateString() : ''}
            </span>
            {v?.standardPathUsed ? ' via the Standard Path' : ''}
          </>
        ),
      };
    }

    case ActivityType.ETA_MANUALLY_UPDATED: {
      const v = activity.value as EtaManuallyUpdatedActivityValue | null;
      return {
        description: 'manually changed due date',
        details: (
          <>
            from{' '}
            <span className='font-semibold'>
              {v?.oldEta ? new Date(v.oldEta).toLocaleDateString() : 'none'}
            </span>{' '}
            to{' '}
            <span className='font-semibold'>
              {v?.newEta ? new Date(v.newEta).toLocaleDateString() : ''}
            </span>
            {v?.reason ? <>: {v.reason}</> : ''}
          </>
        ),
      };
    }

    case ActivityType.ETA_RISK_DETECTED: {
      const v = activity.value as EtaRiskDetectedActivityValue | null;
      return {
        description: 'detected planning risk',
        details: (
          <>
            stage deadline{' '}
            <span className='font-semibold'>
              {v?.stageEta ? new Date(v.stageEta).toLocaleDateString() : ''}
            </span>{' '}
            is later than due date{' '}
            <span className='font-semibold'>
              {v?.ticketEta ? new Date(v.ticketEta).toLocaleDateString() : ''}
            </span>
          </>
        ),
      };
    }

    case ActivityType.ETA_RISK_ACKNOWLEDGED: {
      const v = activity.value as EtaRiskAcknowledgedActivityValue | null;
      return {
        description: 'acknowledged planning risk',
        details: v?.reason || '',
      };
    }

    case ActivityType.ETA_RISK_REOPENED: {
      const v = activity.value as EtaRiskReopenedActivityValue | null;
      return {
        description: 'planning risk reopened',
        details: v?.changedInputs?.length ? `${v.changedInputs.join(', ')} changed` : '',
      };
    }

    case ActivityType.ETA_RISK_RESOLVED: {
      const v = activity.value as EtaRiskResolvedActivityValue | null;
      const causeText: Record<string, string> = {
        CONDITION_NO_LONGER_TRUE: 'the condition no longer applies',
        TERMINAL_STATUS: 'the ticket reached a terminal status',
        MANUAL_DATE_CHANGE: 'the due date was changed manually',
      };
      return {
        description: 'planning risk resolved',
        details: v?.cause ? causeText[v.cause] || '' : '',
      };
    }

    case ActivityType.USER_GROUP_ID: {
      const oldGroup = userGroups?.find(g => g.id === value?.oldValue);
      const newGroup = userGroups?.find(g => g.id === value?.newValue);

      if (value?.newValue && value?.oldValue) {
        return {
          description: 'transferred ticket',
          details: (
            <>
              from <span className='font-semibold'>{oldGroup?.name || 'Unknown'}</span> to{' '}
              <span className='font-semibold'>{newGroup?.name || 'Unknown'}</span>
            </>
          ),
        };
      } else if (value?.newValue) {
        return {
          description: 'transferred ticket',
          details: (
            <>
              to <span className='font-semibold'>{newGroup?.name || 'Unknown'}</span>
            </>
          ),
        };
      }
      return {
        description: 'removed user group',
        details: oldGroup ? <span className='font-semibold'>{oldGroup.name}</span> : <span />,
      };
    }

    case ActivityType.METADATA:
    case ActivityType.CUSTOM_FIELD:
      if (value?.field === 'flowConfirmation') {
        const confirmationText = value.confirmationText || value.prompt;
        return {
          description: confirmationText
            ? `confirmed “${confirmationText}”`
            : 'completed the confirmation',
          details: '',
        };
      }

      if (value?.field === 'emailReply') {
        return {
          description: 'replied to the email',
          details: '',
        };
      }

      if (value?.field === 'stageFormFile') {
        const fieldLabel = value.fieldName || 'file';
        const filename = value.newFilename || value.oldFilename || 'file';
        const contextName = value.contextName ?? value.stageName;
        const stageSuffix = contextName ? ` in ${contextName} form` : '';
        const action = value.action;

        if (action === 'removed') {
          return {
            description: `removed file from ${fieldLabel}${stageSuffix}`,
            details: <span className='font-semibold'>{filename}</span>,
          };
        }

        if (action === 'updated') {
          return {
            description: `replaced file in ${fieldLabel}${stageSuffix}`,
            details: <span className='font-semibold'>{filename}</span>,
          };
        }

        return {
          description: `uploaded file to ${fieldLabel}${stageSuffix}`,
          details: <span className='font-semibold'>{filename}</span>,
        };
      }

      if (value?.field === 'customField') {
        const fieldLabel = value?.fieldName || 'custom field';
        const contextSuffix = value?.contextName ? ` in ${value.contextName} form` : '';

        // A text field's activity carries no text, only whether it was set, updated or cleared.
        if (activity.activityType === ActivityType.CUSTOM_FIELD) {
          const verb = value?.change ?? 'updated';
          return { description: `${verb} ${fieldLabel}${contextSuffix}`, details: '' };
        }

        const oldValue =
          typeof value?.oldValue === 'string'
            ? (customFieldAttachmentFilenameById?.get(value.oldValue) ?? value.oldValue)
            : value?.oldValue;
        const newValue =
          typeof value?.newValue === 'string'
            ? (customFieldAttachmentFilenameById?.get(value.newValue) ?? value.newValue)
            : value?.newValue;

        if (oldValue && newValue) {
          return {
            description: `updated ${fieldLabel}${contextSuffix}`,
            details: (
              <>
                from <span className='font-semibold'>{withPiiChips(oldValue)}</span> to{' '}
                <span className='font-semibold'>{withPiiChips(newValue)}</span>
              </>
            ),
          };
        }

        if (newValue) {
          return {
            description: `set ${fieldLabel}${contextSuffix}`,
            details: <span className='font-semibold'>{withPiiChips(newValue)}</span>,
          };
        }

        return {
          description: `cleared ${fieldLabel}${contextSuffix}`,
          details: oldValue ? <span className='font-semibold'>{withPiiChips(oldValue)}</span> : '',
        };
      }

      if (value?.field === 'emailReply') {
        return { description: 'sent an automated email reply', details: '' };
      }

      if (value?.field === 'csatRequest') {
        return { description: 'sent a CSAT survey to the customer', details: '' };
      }

      return {
        description: 'updated metadata',
        details: '',
      };

    case ActivityType.REFERENCE_TICKET: {
      const action = value?.action;
      if (action === 'created') {
        return {
          description: 'added related ticket',
          details: (
            <>
              <span className='font-semibold'>{withPiiChips(referenceTitle)}</span> (
              {formatReferenceLabel(value?.relationType as TicketReferenceRelation)})
            </>
          ),
        };
      }

      if (action === 'removed') {
        return {
          description: 'removed related ticket',
          details: (
            <>
              <span className='font-semibold'>{withPiiChips(referenceTitle)}</span> (
              {formatReferenceLabel(value?.relationType as TicketReferenceRelation)})
            </>
          ),
        };
      }

      if (action === 'updated') {
        return {
          description: 'updated related ticket label',
          details: (
            <>
              from{' '}
              <span className='font-semibold'>
                {formatReferenceLabel(value?.oldRelationType as TicketReferenceRelation)}
              </span>{' '}
              to{' '}
              <span className='font-semibold'>
                {formatReferenceLabel(value?.relationType as TicketReferenceRelation)}
              </span>{' '}
              for <span className='font-semibold'>{withPiiChips(referenceTitle)}</span>
            </>
          ),
        };
      }

      return {
        description: 'updated related ticket',
        details: <span className='font-semibold'>{withPiiChips(referenceTitle)}</span>,
      };
    }

    case ActivityType.SUBTICKET_CREATED:
    case ActivityType.SUBTICKET_LINKED:
    case ActivityType.SUBTICKET_UNLINKED: {
      const subTicketXyneId =
        value?.subTicketXyneId || value?.subTicketId?.substring(0, 8).toUpperCase();
      // Newer rows carry the action in the activity type; older ones only in the value.
      const subTicketAction =
        activity.activityType === ActivityType.SUBTICKET_LINKED
          ? 'linked'
          : activity.activityType === ActivityType.SUBTICKET_UNLINKED
            ? 'unlinked'
            : value?.subTicketAction;
      const description =
        subTicketAction === 'linked'
          ? 'linked subticket'
          : subTicketAction === 'unlinked'
            ? 'unlinked subticket'
            : 'created subticket';
      return {
        description,
        details: <span className='font-semibold'>{subTicketXyneId}</span>,
      };
    }

    case ActivityType.BOARD: {
      const oldBoard = boards?.find(b => b.id === value?.oldValue);
      const newBoard = boards?.find(b => b.id === value?.newValue);
      return {
        description: 'moved ticket from board',
        details: (
          <>
            <span className='font-semibold'>{oldBoard?.name || value?.oldValue || ''}</span> to{' '}
            <span className='font-semibold'>{newBoard?.name || value?.newValue || ''}</span>
          </>
        ),
      };
    }

    case ActivityType.IS_ARCHIVED:
      return {
        description: 'archived the ticket',
        details: '',
      };

    case ActivityType.EMAIL_SENT:
      return {
        description: value?.emailType === 'COMPOSE' ? 'sent an email' : 'sent an email reply',
        details: '',
      };

    case ActivityType.TICKET_CREATED:
      return {
        description: 'created the ticket',
        details: '',
      };

    case ActivityType.CSAT_RECEIVED:
      return {
        description: 'CSAT received',
        details: (
          <>
            <span className='font-semibold'>{String(value?.rating ?? '')}</span>
            {typeof value?.score === 'number' ? <> ({value.score}/5)</> : null}
          </>
        ),
        hideActorName: true,
      };

    case ActivityType.MERGED: {
      const srcId = (activity.value as Record<string, unknown> | null)?.['sourceTicketId'] as
        | string
        | undefined;
      const srcXyneId = (activity.value as Record<string, unknown> | null)?.[
        'sourceTicketXyneId'
      ] as string | undefined;
      if (srcId) {
        return {
          description: 'merged',
          details: (
            <>
              <span className='font-semibold'>{srcXyneId || srcId}</span> into this ticket
            </>
          ),
        };
      }
      return {
        description: 'merged this ticket into',
        details: <span className='font-semibold'>{withPiiChips(referenceTitle)}</span>,
      };
    }

    case ActivityType.UNMERGED: {
      const srcId = (activity.value as Record<string, unknown> | null)?.['sourceTicketId'] as
        | string
        | undefined;
      const srcXyneId = (activity.value as Record<string, unknown> | null)?.[
        'sourceTicketXyneId'
      ] as string | undefined;
      if (srcId) {
        return {
          description: 'unmerged',
          details: (
            <>
              <span className='font-semibold'>{srcXyneId || srcId}</span> from this ticket
            </>
          ),
        };
      }
      return {
        description: 'unmerged this ticket from',
        details: <span className='font-semibold'>{withPiiChips(referenceTitle)}</span>,
      };
    }

    case ActivityType.TAGS: {
      const action = value?.action;
      const labelName = value?.newValue || value?.oldValue || '';
      if (action === 'removed') {
        return {
          description: 'removed a label:',
          details: <span className='font-semibold'>{labelName}</span>,
        };
      }
      return {
        description: 'added a label:',
        details: <span className='font-semibold'>{labelName}</span>,
      };
    }

    case ActivityType.PR: {
      const parts = formatPRActivityParts(value as PRActivityValue);

      return {
        description: '',
        details: (
          <span>
            {parts.map((part, i) => {
              switch (part.type) {
                case 'text':
                  return <span key={i}>{part.value}</span>;
                case 'strong':
                  return (
                    <span key={i} className='font-semibold'>
                      {part.value}
                    </span>
                  );
                case 'link':
                  return (
                    <a
                      key={i}
                      href={part.href}
                      target='_blank'
                      rel='noopener noreferrer'
                      className='font-semibold text-blue-600 hover:underline'
                    >
                      {part.value}
                    </a>
                  );
              }
            })}
          </span>
        ),
      };
    }

    default:
      return {
        description: 'made a change',
        details: '',
      };
  }
};

export const getActivityIcon = (activity: TicketActivityType): ReactElement => {
  const value = activity.value as ActivityValue | null;
  if (activity.activityType === ActivityType.METADATA && value?.field === 'emailReply') {
    return <Mail size={12} className='text-blue-600' />;
  }
  if (activity.activityType === ActivityType.METADATA && value?.field === 'stageFormFile') {
    return <FileText size={12} className='text-blue-600' />;
  }
  if (activity.activityType === ActivityType.METADATA && value?.field === 'flowConfirmation') {
    return <CircleCheck size={12} className='text-emerald-600' />;
  }

  switch (activity.activityType) {
    case ActivityType.PRIORITY:
      return <TicketPriorityIcon size={12} />;
    case ActivityType.STATUS:
    case ActivityType.STAGE_NAME:
    case ActivityType.PR:
      return <TicketStatusIcon size={12} />;
    case ActivityType.TAGS:
      return <Tag size={12} className='text-gray-400' />;
    case ActivityType.ETA:
    case ActivityType.STAGE_ETA:
    case ActivityType.ETA_AUTO_RECOMPUTED:
    case ActivityType.ETA_MANUALLY_UPDATED:
    case ActivityType.ETA_RISK_DETECTED:
    case ActivityType.ETA_RISK_ACKNOWLEDGED:
    case ActivityType.ETA_RISK_REOPENED:
    case ActivityType.ETA_RISK_RESOLVED:
      return <Calendar size={12} />;
    case ActivityType.SUBTICKET_CREATED:
    case ActivityType.SUBTICKET_LINKED:
    case ActivityType.SUBTICKET_UNLINKED:
      return <FileText size={12} className='text-blue-600' />;
    case ActivityType.BOARD:
      return <SquareKanban size={12} className='text-purple-600' />;
    case ActivityType.IS_ARCHIVED:
      return <Archive size={12} className='text-amber-600' />;
    case ActivityType.MERGED:
      return <GitMerge size={12} className='text-blue-600' />;
    case ActivityType.UNMERGED:
      return <GitMerge size={12} className='text-green-600' />;
    case ActivityType.PR_REVIEWER:
    case ActivityType.QA:
    case ActivityType.ASSIGNED_TO:
      return <SmallUserAvatar userId={activity.updatedBy} />;
    default:
      return <SmallUserAvatar userId={activity.updatedBy} />;
  }
};

export const TicketActivity = ({
  activities,
  users,
  userGroups,
  boards,
  stageVisitFormValues = [],
  flowFormContextId,
}: TicketActivityProps): ReactElement => {
  const [sortOrder, setSortOrder] = useState<SortOrder>('newest');
  const [showExactTime, setShowExactTime] = useState(false);
  const [isOpen, setIsOpen] = useState(false);

  const sortedActivities = useMemo(() => {
    if (!activities) return [];

    return [...activities].sort((a, b) => {
      const timeA = new Date(a.timestamp).getTime();
      const timeB = new Date(b.timestamp).getTime();

      return sortOrder === 'newest' ? timeB - timeA : timeA - timeB;
    });
  }, [activities, sortOrder]);

  const customFieldAttachmentIds = useMemo(() => {
    const ids = new Set<string>();
    activities?.forEach(activity => {
      if (activity.activityType !== ActivityType.METADATA) return;
      const value = activity.value as ActivityValue | null;
      if (value?.field !== 'customField') return;
      if (typeof value.oldValue === 'string' && isPotentialAttachmentId(value.oldValue)) {
        ids.add(value.oldValue);
      }
      if (typeof value.newValue === 'string' && isPotentialAttachmentId(value.newValue)) {
        ids.add(value.newValue);
      }
    });
    return Array.from(ids);
  }, [activities]);

  const [customFieldAttachments] = useCachedQuery(
    queries.attachmentsByIds({ attachmentIds: customFieldAttachmentIds }),
    { enabled: customFieldAttachmentIds.length > 0 },
  );

  const customFieldAttachmentFilenameById = useMemo(() => {
    const attachments = Array.isArray(customFieldAttachments) ? customFieldAttachments : [];
    return new Map(attachments.map(attachment => [attachment.id, attachment.originalFilename]));
  }, [customFieldAttachments]);

  const toggleSort = () => {
    setSortOrder(prev => (prev === 'newest' ? 'oldest' : 'newest'));
  };
  return (
    <div className='pt-[30px]' data-testid='ticket-activity-section'>
      <div className='mb-1.5 flex items-center gap-2.5'>
        <button
          type='button'
          onClick={() => setIsOpen(prev => !prev)}
          aria-expanded={isOpen}
          className='flex items-center gap-[9px] rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
          data-track-category='Tickets'
          data-track-name='ToggleActivitySection'
        >
          <ChevronRight
            size={12}
            className={cn(
              'w-3 shrink-0 text-muted-foreground/70 transition-transform duration-150 ',
              isOpen && 'rotate-90',
            )}
          />
          <span className='text-[11px] font-semibold uppercase tracking-[0.45px] text-muted-foreground'>
            Activity
          </span>
          <span className='font-mono text-[11px] tabular-nums text-muted-foreground/70'>
            {sortedActivities.length}
          </span>
        </button>

        <div className='flex-1' />

        {isOpen && (
          <>
            <DetailToggle
              checked={showExactTime}
              onChange={setShowExactTime}
              label='Exact time'
              title='Show exact timestamps'
            />
            <button
              type='button'
              onClick={toggleSort}
              className='flex h-[26px] items-center gap-1.5 rounded-lg px-1.5 text-[12.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
              title={sortOrder === 'newest' ? 'Newest to oldest' : 'Oldest to newest'}
              data-track-category='Tickets'
              data-track-name='ToggleActivitySort'
              data-track-metadata={JSON.stringify({ sortOrder })}
            >
              <ArrowUpDown size={14} />
              <span className='whitespace-nowrap'>
                {sortOrder === 'newest' ? 'Newest first' : 'Oldest first'}
              </span>
            </button>
          </>
        )}
      </div>

      {!isOpen ? null : sortedActivities.length > 0 ? (
        <div className='relative' data-testid='ticket-activity-list'>
          {sortedActivities.map((activity, index) => (
            <ActivityComponent
              key={activity.id}
              activity={activity}
              index={index}
              users={users}
              userGroups={userGroups}
              {...(boards !== undefined ? { boards } : {})}
              activities={sortedActivities}
              showExactTime={showExactTime}
              stageVisitFormValues={stageVisitFormValues}
              {...(flowFormContextId ? { flowFormContextId } : {})}
              customFieldAttachmentFilenameById={customFieldAttachmentFilenameById}
            />
          ))}
        </div>
      ) : (
        <div className='text-center py-12 text-muted-foreground'>
          <Activity className='w-12 h-12 mx-auto mb-3 opacity-50' />
          <p className='text-sm'>No activity yet</p>
        </div>
      )}
    </div>
  );
};

export const ActivityComponent = ({
  activity,
  index,
  users,
  boards,
  userGroups,
  activities,
  showExactTime,
  stageVisitFormValues = [],
  flowFormContextId,
  customFieldAttachmentFilenameById,
}: {
  activity: TicketActivityType;
  index: number;
  users: User[] | undefined;
  boards?: { id: string; name: string }[];
  userGroups: UserGroup[] | undefined;
  activities: TicketActivityType[];
  showExactTime: boolean;
  stageVisitFormValues?: StageVisitFormValues[];
  flowFormContextId?: string;
  customFieldAttachmentFilenameById?: ReadonlyMap<string, string>;
}) => {
  const activityUser = users?.find(u => u.id === activity.updatedBy);
  const parsedValue = readActivityValue<ActivityValue>(activity.value);
  const isAutomationActivity = parsedValue?.isAutomation === true;
  const isAiActivity = parsedValue?.isAiClassification === true;
  const { description, details, hideActorName } = getActivityDescription(
    activity,
    users,
    boards,
    userGroups,
    customFieldAttachmentFilenameById,
  );
  const isLast = index === activities.length - 1;

  // Match stage move activity to form submission by stage name + timestamp (60s tolerance).
  const activityValue = activity.value as { field?: string; newValue?: string } | null;
  const isStageMove =
    (activity.activityType === ActivityType.STAGE_NAME ||
      activity.activityType === ActivityType.STATUS) &&
    activityValue?.field === 'stageName';
  const isFlowFormCompletion =
    !!flowFormContextId &&
    activity.activityType === ActivityType.STATUS &&
    activityValue?.field === 'statusV2' &&
    activityValue.newValue === 'COMPLETED';

  const matchedFormVisit = isFlowFormCompletion
    ? stageVisitFormValues
        .filter(sv => sv.stageId === flowFormContextId)
        .filter(sv => sv.enteredAt <= new Date(activity.timestamp).getTime() + 60_000)
        .sort((a, b) => b.enteredAt - a.enteredAt)[0]
    : isStageMove
      ? matchFormVisit(stageVisitFormValues, activityValue?.newValue, activity.timestamp)
      : undefined;

  return (
    <div
      key={activity.id}
      className='relative flex min-h-[44px] items-stretch gap-3'
      data-testid={`ticket-activity-item-${activity.activityType}`}
    >
      {/* Icon */}
      <div className='flex w-[18px] shrink-0 flex-col items-center'>
        <span className='mt-[5px] flex items-center justify-center'>
          {getActivityIcon(activity)}
        </span>
        {!isLast && <span className='mt-1.5 w-px flex-1 bg-border' />}
      </div>

      {/* Content */}
      <div className='flex min-w-0 flex-1 flex-col pt-0.5 pb-3.5'>
        <div className='flex min-w-0 items-start justify-between gap-3.5'>
          <p className='min-w-0 flex-1 text-[13.5px] leading-[1.6] text-muted-foreground text-pretty'>
            {activity.activityType !== ActivityType.PR &&
              !hideActorName &&
              (isAiActivity
                ? 'AI classification'
                : isAutomationActivity
                  ? 'Automation'
                  : getUserDisplayName(activityUser) || 'Someone')}{' '}
            {description}
            {details && <span className='text-muted-foreground'> {details}</span>}
          </p>
          <Tooltip content={formatExactTimestamp(activity.timestamp)}>
            <span className='shrink-0 cursor-default whitespace-nowrap pt-0.5 text-[12.5px] tabular-nums text-muted-foreground/70'>
              {showExactTime
                ? formatExactTimestamp(activity.timestamp)
                : formatTimestamp(activity.timestamp)}
            </span>
          </Tooltip>
        </div>

        {/* Inline form submission viewer (shared with the Messages thread) */}
        {matchedFormVisit && (
          <FormSubmissionBlock
            formValues={matchedFormVisit.formValues}
            version={matchedFormVisit.version}
          />
        )}
      </div>
    </div>
  );
};
