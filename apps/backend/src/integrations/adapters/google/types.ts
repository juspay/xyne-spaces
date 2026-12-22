import type { SubjectPriority, UnreadableString } from '@xyne/spec';

/** Google Pub/Sub push notification envelope */
export interface GooglePubSubMessage {
  message: {
    data: string;
    messageId: string;
    publishTime: string;
  };
  subscription: string;
}

/** Decoded base64 payload inside Pub/Sub message.data */
export interface GooglePubSubData {
  emailAddress: string;
  historyId: string;
}

/**
 * A Gmail message as the desk ingests it, sealed (readSealedEmail): its texts as sealed values built by
 * compose `gmailMessageText`, everything the pipeline decides on as facts (fact `gmailMessage`). The
 * backend never holds the subject, body or sender name as text.
 */
export interface SealedParsedEmail {
  messageId: string;
  threadId: string;
  /** Null when the message has no subject. */
  subject: UnreadableString | null;
  /** The subject without reply / forward prefixes, for a new ticket's title; null without a subject. */
  ticketTitle: UnreadableString | null;
  /** The cleaned body the desk stores (HTML, else text). */
  body: UnreadableString;
  /** The From display name, else its address, else 'Unknown'. */
  senderName: UnreadableString;
  /** Addresses only (their display names stay sealed). */
  from: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  /** ISO 8601, or null when the Date header does not parse. */
  date: string | null;
  rfcMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  subjectPriority: SubjectPriority;
  /** Google Meet links in the stored body. */
  meetLinks: string[];
  attachmentCount: number;
}

/** OAuth credentials stored encrypted in ExternalSource.credentials */
export interface GoogleCredentials {
  accessToken: string;
  refreshToken: string;
  email: string;
}
