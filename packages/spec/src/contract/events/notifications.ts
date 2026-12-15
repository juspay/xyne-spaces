import { z } from 'zod';
import { defineEvent } from '../../core/event.js';
import { unreadableString } from '../../core/unreadable-string.js';

/** A date as the backend holds it; an ISO string once the event has been through JSON. */
const eventDate = z.coerce.date<Date | string>();

/** Ids and display fields a client routes and renders from. Plain JSON: nothing sealed goes in here. */
const plainData = z.record(z.string(), z.unknown());

/**
 * One notification for one recipient. `title` and `message` are readable text that names no
 * sealed content ("Sent a message"). `preview` is the text built from the sealed content it is
 * about (a message's), shown in place of `message` by a client that can open it.
 */
const notification = z.object({
  id: z.string(),
  /** The recipient: a workspace user. */
  userId: z.string(),
  sourceUserId: z.string(),
  type: z.string(),
  title: z.string(),
  message: z.string(),
  preview: unreadableString().optional(),
  actionUrl: z.string().nullish(),
  data: plainData.optional(),
  createdAt: eventDate,
  workspaceId: z.string().optional(),
  workspaceName: z.string().optional(),
});

/** Redis `orgmember:<orgMemberId>:events`: a notification for every device of an org member. */
export const orgMemberNotificationEvent = defineEvent(
  'orgmember.notification_received',
  z.object({
    type: z.literal('notification_received'),
    orgMemberId: z.string(),
    data: notification,
    timestamp: eventDate,
  }),
);

/** Socket `notification_received`: the notification as one socket gets it, `preview` encrypted for that client. */
export const notificationReceivedSocketEvent = defineEvent(
  'notification_received',
  z.object({
    notification,
    timestamp: eventDate,
  }),
);

/** A push to one device (the `mobile_push` and `incoming_call` queues); `preview` as in a notification. */
export const mobilePushJob = defineEvent(
  'mobile_push',
  z.object({
    channel: z.literal('mobile_push'),
    userId: z.string(),
    sessionId: z.string(),
    /** Unused by the consumer, which reads the token from the session row; kept optional for jobs already queued. */
    token: z.string().optional(),
    voipToken: z.string().optional(),
    platform: z.string(),
    appVersion: z.string().optional(),
    payload: z.object({
      type: z.string(),
      title: z.string(),
      message: z.string(),
      preview: unreadableString().optional(),
      notificationId: z.string().optional(),
      actionUrl: z.string().optional(),
      relatedEntityType: z.string().optional(),
      relatedEntityId: z.string().optional(),
      metadata: plainData.optional(),
      /** The client warms its caches from this push and shows no banner (the sender's own devices). */
      prefetchOnly: z.boolean().optional(),
    }),
    /** The recipient's workspace. Absent on jobs queued with no workspace in context: delivery then looks the recipient up. */
    workspaceId: z.string().optional(),
    /**
     * The device's login in the notification's workspace: `payload.preview` is encrypted for it
     * at delivery, and the push names its workspace. Absent: the push goes out without a preview.
     */
    workspaceLogin: z.object({ id: z.string(), workspaceId: z.string() }).optional(),
  }),
);
