import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

const dateish = z.union([z.date(), z.string()]);

// Recurring scheduled channel messages (dashboard login; channel admins). The fields are checked
// by the controller, as before (its messages are shown to the user). The schedule is weekly
// (daysOfWeek "0,1,..") or monthly (daysOfWeek "-" with monthlyMode and monthlyValue).

const scheduledMessage = z.object({
  id: z.string(),
  title: unreadableString(),
  messageContent: unreadableString(),
  channelId: z.string(),
  channelConnectId: z.string().nullable(),
  daysOfWeek: z.string(),
  monthlyMode: z.string().nullable(),
  monthlyValue: z.number().nullable(),
  scheduledTime: z.string(),
  isActive: z.boolean(),
  createdBy: z.string(),
  workspaceId: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
});
const schedule = {
  daysOfWeek: z.string().optional(),
  monthlyMode: z.string().optional(),
  /** A number, or a numeric string (read with Number(), as before). */
  monthlyValue: z.union([z.number(), z.string()]).optional(),
};
const id = z.object({ id: z.string().min(1) });
/** title and messageContent are UnreadableStrings (ScheduledMessage): checked on their stored length. */
const textFacts = { rawLength: derive.rawLength } as const;

/** `/scheduled-messages`. Key order is the mount order. */
export const scheduledMessages = route('/scheduled-messages', {
  /** Every scheduled message of the channels the caller administers; `canEdit` per message. */
  list: {
    method: 'GET',
    path: '',
    response: z.object({ scheduledMessages: z.array(scheduledMessage.extend({ canEdit: z.boolean() })) }),
  },
  /** Answers 201. scheduledTime is HH:mm; title at most 100, message at most 4000 characters. */
  create: {
    method: 'POST',
    path: '',
    body: z.object({ channelId: z.string().optional(), title: unreadableString().optional(), messageContent: unreadableString().optional(), scheduledTime: z.string().optional(), ...schedule }),
    sourceToDerived: { title: textFacts, messageContent: textFacts },
    response: z.object({ scheduledMessage }),
  },
  /** The creator while they are a channel admin, else any channel admin. */
  update: {
    method: 'PUT',
    path: '/:id',
    params: id,
    body: z.object({ title: unreadableString().optional(), messageContent: unreadableString().optional(), scheduledTime: z.string().optional(), isActive: z.boolean().optional(), ...schedule }),
    sourceToDerived: { title: {}, messageContent: {} },
    response: z.object({ scheduledMessage }),
  },
  delete: {
    method: 'DELETE',
    path: '/:id',
    params: id,
    response: z.object({ success: z.boolean() }),
  },
});
