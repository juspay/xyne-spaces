import { mobilePushJob, type EventPayload, type EventWire } from '@xyne/spec';

export interface NotificationEvent {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  actionUrl?: string;
  data?: Record<string, any>;
  createdAt: Date;
  workspaceId?: string;
  workspaceName?: string;
}

export enum NotificationStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  DELIVERED = 'delivered',
  FAILED = 'failed',
  ACKNOWLEDGED = 'acknowledged',
}

export enum DeliveryChannel {
  WEBSOCKET = 'websocket',
  MOBILE_PUSH = 'mobile_push',
}

// WebSocket notification job data (existing)
export interface WebSocketJobData {
  channel: DeliveryChannel.WEBSOCKET;
  event: NotificationEvent;
  attempt: number;
  maxAttempts: number;
  acknowledgedAt?: string;
  status?: 'pending' | 'processing' | 'delivered' | 'acknowledged' | 'failed';
}

/** A push to one device, as the backend holds it: `payload.preview` is an UnreadableString. */
type MobilePushJob = EventPayload<typeof mobilePushJob>;
export type MobilePushPayload = MobilePushJob['payload'];
export type MobilePushJobData = Omit<MobilePushJob, 'channel'> & { channel: DeliveryChannel.MOBILE_PUSH };

/** The job as it sits in the queue: `payload.preview` is the ciphertext the box held. */
export type QueuedMobilePushJob = EventWire<typeof mobilePushJob>;

// Union type for all job data
export type NotificationJobData = WebSocketJobData | QueuedMobilePushJob;

// Legacy type alias for backward compatibility
export type LegacyNotificationJobData = WebSocketJobData;

export interface NotificationDeliveryResult {
  success: boolean;
  deliveredAt?: Date;
  error?: string;
  errorCode?: string;
  isRetryable?: boolean;
}

export interface NotificationChannelHandler {
  deliver(event: NotificationEvent): Promise<NotificationDeliveryResult>;
}

export interface UserBucketEntry {
  userId: string;
  events: NotificationEvent[];
  lastUpdated: Date;
}
