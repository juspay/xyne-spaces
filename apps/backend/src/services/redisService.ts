import Redis from 'ioredis';
import { logger } from '@/utils/logger';
import { orgMemberNotificationEvent, type EventPayload } from '@xyne/spec';
import { createRedisClient, getBaseRedisOptions, connectWithRetryForever } from './redisFactory';
import { eventForWire, eventFromWire } from '@/framework/unreadableEvent';

/** Revoked auth session ids, one entry per revocation; every pod reads it to close their sockets. */
const AUTH_SESSIONS_REVOKED_STREAM = 'auth:revoked-sessions';
// Approximate trim: a pod only needs the entries since its last read.
const AUTH_SESSIONS_REVOKED_STREAM_MAXLEN = 10_000;

export interface ChatMessage {
  messageId: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  content: string;
  msgType: string;
  createdAt: Date;
}

export interface SessionEvent {
  type: 'user_joined' | 'user_left' | 'session_created' | 'session_updated';
  sessionId: string;
  userId?: string;
  data?: any;
}

export interface UserEvent {
  type: 'channel_added' | 'channel_removed' | 'participant_added' | 'participant_removed' | 'user_mentioned' | 'incoming_call' | 'call_ended' | 'call_cancelled' | 'recap_unread_count_updated' | 'recap_generated' | 'recap_cleanup_completed' | 'data_source_ingestion_updated' | 'data_source_ingestion_progress' | 'client_command' | 'ephemeral_message' | 'open_screen_message';
  userId: string;
  data: any;
  timestamp: Date;
}

/** A notification for every device of an org member; `data.preview` is an UnreadableString. */
export type OrgMemberEvent = EventPayload<typeof orgMemberNotificationEvent>;

export interface PresenceEvent {
  userId: string;
  /** The user's workspace; the event is only delivered to sockets of this workspace. */
  workspaceId: string;
  status: 'ONLINE' | 'AWAY' | 'OFFLINE';
}

/** The denormalized ticket fields the kanban count rooms are derived from. */
export interface TicketCountsSnapshot {
  id: string;
  workspaceId: string;
  boardId: string | null;

  channelId: string | null;
  projectId: string | null;
  stageName: string | null;
  statusV2: string | null;
  priority: string | null;
  assignedTo: string | null;
  createdBy: string | null;
  userGroupId: string | null;
  ticketType: string | null;
  isStageOverdue?: boolean;
  eta: number | null;
  createdAt: number;
  tags?: string[];
  prReviewers?: string[];
  qaAssigned?: string[];
  roleAssignments?: Array<{ roleId: string; userIds: string[] }>;
  formFieldValues?: Record<string, unknown>;
}

export interface TicketCountsEvent {
  operation: 'insert' | 'update';
  ticket: TicketCountsSnapshot;
  previousTicket?: TicketCountsSnapshot | null;
  timestamp: string;
}

export interface LabelUnreadCountsEvent {
  channelId: string;
  timestamp: string;
}

export interface SdlcResourceChangedEvent {
  workspaceId: string;
  kind: string;
}

/** Whose dispatch: the transcriber's, or the keyless Xyne Colleague's, whose /session answers differently. */
export type AgentDispatchRole = 'transcription' | 'colleague';

/** An `agent-dispatch:<id>` record: the room alone (the transcriber's), or `{ role, room }`. */
export function parseAgentDispatch(value: string | null): { role: AgentDispatchRole; room: string } | null {
  if (value === null) return null;
  if (!value.startsWith('{')) return { role: 'transcription', room: value };
  try {
    const { role, room } = JSON.parse(value) as { role?: unknown; room?: unknown };
    return role === 'colleague' && typeof room === 'string' ? { role, room } : null;
  } catch {
    return null;
  }
}

class RedisService {
  private redis: Redis | null = null;
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;
  // Blocking XREAD on the revoked-sessions stream; created by consumeAuthSessionsRevoked.
  private revocationReader: Redis | null = null;

  // Track active subscriptions to prevent duplicate handlers
  private activeSubscriptions = new Set<string>();
  // Track callbacks for each channel (multiple listeners per channel)
  private subscriptionCallbacks = new Map<string, Function[]>();

  constructor() {
    this.initializeRedis();
  }

  public getRedisConfig() {
    return getBaseRedisOptions('default');
  }

  private initializeRedis(): void {
    try {
      this.redis = createRedisClient('main');
      this.publisher = createRedisClient('publisher');
      this.subscriber = createRedisClient('subscriber');
    } catch (error) {
      logger.error('Failed to initialize Redis:', error);
    }
  }

  async connect(): Promise<void> {
    await Promise.all([
      this.redis ? connectWithRetryForever(this.redis, 'main') : Promise.resolve(),
      this.publisher ? connectWithRetryForever(this.publisher, 'publisher') : Promise.resolve(),
      this.subscriber ? connectWithRetryForever(this.subscriber, 'subscriber') : Promise.resolve(),
    ]);
    logger.info('All Redis connections established');
  }

  /**
   * Run `callback` every time the subscriber connection is ready again after a drop
   * (not on the first connect). ioredis re-subscribes on its own, but messages
   * published while it was down are gone, so state-bearing listeners must resync.
   */
  onSubscriberReconnect(callback: () => void): void {
    if (!this.subscriber) return;
    let connectedBefore = this.subscriber.status === 'ready';
    this.subscriber.on('ready', () => {
      if (connectedBefore) {
        logger.warn('[redis:subscriber] reconnected — notifying resync listeners');
        callback();
      }
      connectedBefore = true;
    });
  }

  /**
   * Record that these auth sessions were revoked, for every backend pod to close their open
   * sockets. A stream rather than pub/sub: a pod whose reader was reconnecting resumes from the
   * last entry it read instead of losing the ones in between.
   */
  async publishAuthSessionsRevoked(sessionIds: string[]): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    if (sessionIds.length === 0) return;
    await this.redis.xadd(
      AUTH_SESSIONS_REVOKED_STREAM,
      'MAXLEN',
      '~',
      String(AUTH_SESSIONS_REVOKED_STREAM_MAXLEN),
      '*',
      'sids',
      JSON.stringify(sessionIds),
    );
  }

  /**
   * Read every revoked-sessions entry on its own connection (XREAD blocks it) and hand the sids
   * to `callback`. No consumer group: each pod reads every entry, since each holds its own
   * sockets. Starts after the newest entry; older revocations are refused at the handshake.
   */
  async consumeAuthSessionsRevoked(callback: (sessionIds: string[]) => void): Promise<void> {
    if (this.revocationReader) return;
    const reader = createRedisClient('auth-revocations');
    this.revocationReader = reader;
    await connectWithRetryForever(reader, 'auth-revocations');

    let lastId: string | null = null;
    while (this.revocationReader === reader) {
      try {
        if (lastId === null) {
          const [newest] = await reader.xrevrange(AUTH_SESSIONS_REVOKED_STREAM, '+', '-', 'COUNT', 1);
          lastId = newest?.[0] ?? '0-0';
        }
        const result: [stream: string, entries: [id: string, fields: string[]][]][] | null = await reader.xread('COUNT', 100, 'BLOCK', 10_000, 'STREAMS', AUTH_SESSIONS_REVOKED_STREAM, lastId);
        for (const [, entries] of result ?? []) {
          for (const [id, fields] of entries) {
            lastId = id;
            const raw = fields[fields.indexOf('sids') + 1];
            try {
              const sessionIds: unknown = JSON.parse(raw ?? '[]');
              if (Array.isArray(sessionIds)) callback(sessionIds.filter((sid): sid is string => typeof sid === 'string'));
            } catch {
              logger.warn(`[redis:auth-revocations] Skipping malformed entry ${id}`);
            }
          }
        }
      } catch (error) {
        if (this.revocationReader !== reader) break;
        logger.error('[redis:auth-revocations] Read failed; retrying', {
          error: error instanceof Error ? error.message : String(error),
        });
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  }

  async disconnect(): Promise<void> {
    try {
      if (this.revocationReader) {
        const reader = this.revocationReader;
        this.revocationReader = null;
        reader.disconnect();
      }
      if (this.redis) await this.redis.disconnect();
      if (this.publisher) await this.publisher.disconnect();
      if (this.subscriber) await this.subscriber.disconnect();
      logger.info('All Redis connections closed');
    } catch (error) {
      logger.error('Error disconnecting from Redis:', error);
    }
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    if (!this.redis) {
      logger.warn('[REDIS] Cannot srem - Redis not initialized');
      return 0;
    }
    return await this.redis.srem(key, ...members);
  }

  async scard(key: string): Promise<number> {
    if (!this.redis) {
      logger.warn('[REDIS] Cannot scard - Redis not initialized');
      return 0;
    }
    return await this.redis.scard(key);
  }

  // Session participant management
  async addParticipantToSession(sessionId: string, userId: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `session:${sessionId}:participants`;
    await this.redis.sadd(key, userId);
    await this.redis.expire(key, 86400); // Expire in 24 hours
  }

  async removeParticipantFromSession(sessionId: string, userId: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `session:${sessionId}:participants`;
    await this.redis.srem(key, userId);
  }

  async getSessionParticipants(sessionId: string): Promise<string[]> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `session:${sessionId}:participants`;
    return await this.redis.smembers(key);
  }

  // WebSocket connection management
  async addUserConnection(userId: string, socketId: string, platform: string = 'web'): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `user:${userId}:connections`;
    await this.redis.sadd(key, socketId);
    await this.redis.expire(key, 3600); // Expire in 1 hour

    // Store platform metadata
    const platformKey = `user:${userId}:socket:${socketId}:platform`;
    await this.redis.set(platformKey, platform, 'EX', 3600);
  }

  async removeUserConnection(userId: string, socketId: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `user:${userId}:connections`;
    await this.redis.srem(key, socketId);
    
    // Clean up platform metadata
    const platformKey = `user:${userId}:socket:${socketId}:platform`;
    await this.redis.del(platformKey);
  }

  async getUserConnections(userId: string): Promise<string[]> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `user:${userId}:connections`;
    return await this.redis.smembers(key);
  }

  // Cross-workspace broadcast registry. Keyed on orgMemberId — the person-level
  // identity that stays constant across per-workspace User rows.
  async addOrgMemberConnection(orgMemberId: string, socketId: string, platform: string = 'web'): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `orgmember:${orgMemberId}:connections`;
    await this.redis.sadd(key, socketId);
    await this.redis.expire(key, 3600);

    const platformKey = `orgmember:${orgMemberId}:socket:${socketId}:platform`;
    await this.redis.set(platformKey, platform, 'EX', 3600);
  }

  async removeOrgMemberConnection(orgMemberId: string, socketId: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `orgmember:${orgMemberId}:connections`;
    await this.redis.srem(key, socketId);

    const platformKey = `orgmember:${orgMemberId}:socket:${socketId}:platform`;
    await this.redis.del(platformKey);
  }

  async getOrgMemberConnections(orgMemberId: string): Promise<string[]> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `orgmember:${orgMemberId}:connections`;
    return await this.redis.smembers(key);
  }

  async getOrgMemberSocketPlatform(orgMemberId: string, socketId: string): Promise<string | null> {
    if (!this.redis) throw new Error('Redis not initialized');

    const platformKey = `orgmember:${orgMemberId}:socket:${socketId}:platform`;
    return await this.redis.get(platformKey);
  }

  // 24h so the post-call webhook still finds it after long calls.
  async setCallTicketLink(connectionId: string, callId: string, ticketId: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    await this.redis.set(`call-ticket:${connectionId}:${callId}`, ticketId, 'EX', 86400);
  }

  async getCallTicketLink(connectionId: string, callId: string): Promise<string | null> {
    if (!this.redis) throw new Error('Redis not initialized');
    return this.redis.get(`call-ticket:${connectionId}:${callId}`);
  }

  // Pre-connections key, read only as a fallback; remove once links set before the change have expired.
  async getOzonetelCallTicket(workspaceId: string, callId: string): Promise<string | null> {
    if (!this.redis) throw new Error('Redis not initialized');
    return this.redis.get(`ozonetel:call-ticket:${workspaceId}:${callId}`);
  }

  /**
   * Every agent dispatch the backend creates, so /session only answers for real ones, and for the
   * agent it was made for (`role`), in one key that can't disagree with itself. The transcriber's
   * record is the room name alone, as before; any other agent's is `{ role, room }`.
   */
  async recordAgentDispatch(dispatchId: string, roomName: string, ttlSeconds: number, role: AgentDispatchRole = 'transcription'): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    const record = role === 'transcription' ? roomName : JSON.stringify({ role, room: roomName });
    await this.redis.set(`agent-dispatch:${dispatchId}`, record, 'EX', ttlSeconds);
  }

  /**
   * Binds a dispatch recorded for `roomName` to the first agent public key that claims it, and
   * says which agent it was made for. A retry with the same key gets the same answer, so a lost
   * response doesn't strand the agent. A request naming another room never binds it, so it can't
   * lock the agent out; a record naming an agent this backend doesn't know is `unknown`.
   */
  async claimAgentDispatch(
    dispatchId: string,
    roomName: string,
    agentPublicKey: string,
    ttlSeconds: number,
  ): Promise<{ claim: 'claimed_by_caller' | 'unknown' | 'claimed'; role?: AgentDispatchRole }> {
    if (!this.redis) throw new Error('Redis not initialized');
    const record = parseAgentDispatch(await this.redis.get(`agent-dispatch:${dispatchId}`));
    if (!record || record.room !== roomName) return { claim: 'unknown' };
    const claimKey = `agent-dispatch-claim:${dispatchId}`;
    await this.redis.set(claimKey, agentPublicKey, 'EX', ttlSeconds, 'NX');
    const claim = (await this.redis.get(claimKey)) === agentPublicKey ? 'claimed_by_caller' : 'claimed';
    return { claim, role: record.role };
  }

  // Session subscription management
  async subscribeToSession(sessionId: string, socketId: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `session:${sessionId}:sockets`;
    await this.redis.sadd(key, socketId);
    await this.redis.expire(key, 3600); // Expire in 1 hour
  }

  async unsubscribeFromSession(sessionId: string, socketId: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `session:${sessionId}:sockets`;
    await this.redis.srem(key, socketId);
  }

  async getSessionSockets(sessionId: string): Promise<string[]> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `session:${sessionId}:sockets`;
    return await this.redis.smembers(key);
  }

  // Message broadcasting
  async broadcastMessageToSession(sessionId: string, message: ChatMessage): Promise<void> {
    logger.info(`📡 [REDIS-SERVICE] broadcastMessageToSession called:`, {
      sessionId,
      hasPublisher: !!this.publisher,
      messageId: message.messageId,
      conversationId: message.conversationId
    });

    if (!this.publisher) {
      logger.info('❌ [REDIS-SERVICE] Redis publisher not initialized');
      throw new Error('Redis publisher not initialized');
    }

    const channel = `session:${sessionId}:messages`;
    logger.info(`📡 [REDIS-SERVICE] Publishing to channel '${channel}'`);

    await this.publisher.publish(channel, JSON.stringify(message));
    logger.info(`✅ [REDIS-SERVICE] Successfully published message to channel '${channel}'`);
  }

  // User-specific event broadcasting
  async broadcastUserEvent(userId: string, event: UserEvent): Promise<void> {
    if ((event as { type?: string }).type === 'notification_received') {
      throw new Error('notification_received events must be published via orgMemberId');
    }

    logger.info(`👤 [REDIS-SERVICE] broadcastUserEvent called:`, {
      userId,
      eventType: event.type,
      hasPublisher: !!this.publisher
    });

    if (!this.publisher) {
      logger.info('❌ [REDIS-SERVICE] Redis publisher not initialized');
      throw new Error('Redis publisher not initialized');
    }

    const channel = `user:${userId}:events`;
    logger.info(`👤 [REDIS-SERVICE] Publishing user event to channel '${channel}'`);

    await this.publisher.publish(channel, JSON.stringify(event));
    logger.info(`✅ [REDIS-SERVICE] Successfully published user event to channel '${channel}'`);
  }

  async broadcastSessionEvent(sessionId: string, event: SessionEvent): Promise<void> {
    if (!this.publisher) throw new Error('Redis publisher not initialized');

    const channel = `session:${sessionId}:events`;
    await this.publisher.publish(channel, JSON.stringify(event));
  }

  async publishOrgMemberEvent(orgMemberId: string, event: OrgMemberEvent): Promise<void> {
    if (!this.publisher) throw new Error('Redis publisher not initialized');

    const channel = `orgmember:${orgMemberId}:events`;
    let wire: string;
    try {
      wire = JSON.stringify(eventForWire(orgMemberNotificationEvent, event));
    } catch (error) {
      logger.error(`[REDIS-SERVICE] Org-member event for ${channel} does not match its contract; not published`, {
        notificationId: event.data?.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    await this.publisher.publish(channel, wire);
  }

  async broadcastZeroFallbackConfigUpdate(config: { fallbackEnabled: boolean; allowMutations: boolean; pollIntervalMs: number }): Promise<void> {
    if (!this.publisher) {
      logger.info('❌ [REDIS-SERVICE] Redis publisher not initialized for Zero fallback config');
      return;
    }

    const channel = 'global:zero-fallback-config';
    const event = {
      fallbackEnabled: config.fallbackEnabled,
      allowMutations: config.allowMutations,
      pollIntervalMs: config.pollIntervalMs,
      timestamp: new Date()
    };

    try {
      await this.publisher.publish(channel, JSON.stringify(event));
      logger.info('📢 [REDIS-ZERO-FALLBACK] Published config update to Redis:', config);
    } catch (error) {
      logger.error('❌ [REDIS-ZERO-FALLBACK] Failed to publish config update:', error);
    }
  }

  // Subscribe to session channels
  // Global message handler setup flag
  private messageHandlerSetup = false;

  // Set up a single global message handler that routes ALL messages
  private setupGlobalMessageHandler(): void {
    if (this.messageHandlerSetup || !this.subscriber) return;

    logger.info(`🔴 [REDIS-SETUP] Setting up global Redis message handler`);
    this.subscriber.on('message', (receivedChannel: string, data: string) => {
      // Route messages based on channel type
      const callbacks = this.subscriptionCallbacks.get(receivedChannel) || [];
      
      if (callbacks.length === 0) {
        // logger.info(`🔴 [REDIS-SKIP] No callbacks registered for channel: ${receivedChannel}`);
        return;
      }

      try {
        const parsed = JSON.parse(data);
        
        // Log based on channel type for debugging
        if (receivedChannel.includes(':messages')) {
          logger.info(`🔴 [REDIS-MESSAGE] Received on channel: ${receivedChannel}`);
        }

        // Execute all callbacks for this channel
        callbacks.forEach((cb, index) => {
          try {
            cb(parsed);
          } catch (error) {
            logger.error(`Error in callback ${index} for channel ${receivedChannel}:`, error);
          }
        });
      } catch (error) {
        logger.error(`Error parsing message from Redis on channel ${receivedChannel}:`, error);
      }
    });

    this.messageHandlerSetup = true;
  }

  async subscribeToSessionMessages(
    sessionId: string,
    callback: (message: ChatMessage) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = `session:${sessionId}:messages`;

    // Add callback to the list for this channel
    if (!this.subscriptionCallbacks.has(channel)) {
      this.subscriptionCallbacks.set(channel, []);
    }
    this.subscriptionCallbacks.get(channel)!.push(callback);

    // Ensure global message handler is set up
    this.setupGlobalMessageHandler();

    // Only subscribe to Redis if we haven't already
    if (!this.activeSubscriptions.has(channel)) {
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
    }
  }

  async subscribeToSessionEvents(
    sessionId: string,
    callback: (event: SessionEvent) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = `session:${sessionId}:events`;

    // Add callback to the list for this channel
    if (!this.subscriptionCallbacks.has(channel)) {
      this.subscriptionCallbacks.set(channel, []);
    }
    this.subscriptionCallbacks.get(channel)!.push(callback);

    // Ensure global message handler is set up
    this.setupGlobalMessageHandler();

    // Only subscribe to Redis if we haven't already
    if (!this.activeSubscriptions.has(channel)) {
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
    }
  }

  // Subscribe to user-specific events
  async subscribeToUserEvents(
    userId: string,
    callback: (event: UserEvent) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = `user:${userId}:events`;

    // Add callback to the list for this channel
    if (!this.subscriptionCallbacks.has(channel)) {
      this.subscriptionCallbacks.set(channel, []);
    }
    this.subscriptionCallbacks.get(channel)!.push(callback);

    // Ensure global message handler is set up
    this.setupGlobalMessageHandler();

    // Only subscribe to Redis if we haven't already
    if (!this.activeSubscriptions.has(channel)) {
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
    }
  }

  async subscribeToOrgMemberEvents(
    orgMemberId: string,
    callback: (event: OrgMemberEvent) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = `orgmember:${orgMemberId}:events`;

    if (!this.subscriptionCallbacks.has(channel)) {
      this.subscriptionCallbacks.set(channel, []);
    }
    this.subscriptionCallbacks.get(channel)!.push((wire: unknown) => {
      let event: OrgMemberEvent;
      try {
        event = eventFromWire(orgMemberNotificationEvent, wire);
      } catch (error) {
        logger.error(`[ORGMEMBER-EVENT] Event on ${channel} does not match its contract; dropping`, {
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      callback(event);
    });

    this.setupGlobalMessageHandler();

    if (!this.activeSubscriptions.has(channel)) {
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
    }
  }

  async unsubscribeFromOrgMemberEvents(orgMemberId: string): Promise<void> {
    const channel = `orgmember:${orgMemberId}:events`;
    const callbacks = this.subscriptionCallbacks.get(channel);
    if (!callbacks || callbacks.length === 0) {
      await this.unsubscribeFromChannel(channel);
      return;
    }
    // Remove all callbacks and unsubscribe
    await this.unsubscribeFromChannel(channel);
  }

  async subscribeToZeroFallbackConfigUpdates(
    callback: (config: { fallbackEnabled: boolean; allowMutations: boolean; pollIntervalMs: number; timestamp: Date }) => void
  ): Promise<void> {
    if (!this.subscriber) {
      logger.info('❌ [REDIS-SERVICE] Redis subscriber not initialized for Zero fallback config subscription');
      return;
    };

    const channel = 'global:zero-fallback-config';
    if (!this.subscriptionCallbacks.has(channel)) {
      this.subscriptionCallbacks.set(channel, []);
    }
    this.subscriptionCallbacks.get(channel)!.push(callback);
    this.setupGlobalMessageHandler();

    if (!this.activeSubscriptions.has(channel)) {
      logger.info('📢 [REDIS-ZERO-FALLBACK] Subscribing to fallback config channel:', channel);
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
      logger.info('✅ [REDIS-ZERO-FALLBACK] Successfully subscribed to fallback config updates');
    }
  }

  // ============== PRESENCE PUB/SUB ==============
  
  // Global presence channel - all connected clients subscribe to this
  private readonly PRESENCE_CHANNEL = 'global:presence';

  private readonly TICKET_COUNTS_CHANNEL = 'global:ticket-counts';

  private readonly LABEL_UNREAD_COUNTS_CHANNEL = 'global:label-unread-counts';

  private readonly SDLC_RESOURCE_CHANGED_CHANNEL = 'global:sdlc-resource-changed';

  private readonly USER_DISCONNECT_CHANNEL = 'global:user-disconnect';

  /**
   * Ask every pod to close the sockets of users who were deactivated or removed. Socket rooms are
   * per pod (no shared adapter), so each pod hears this and disconnects its own sockets; the
   * reconnect then fails the handshake's leftAt/status check.
   */
  async broadcastUserDisconnect(userIds: string[]): Promise<void> {
    if (!this.publisher) throw new Error('Redis publisher not initialized');
    if (userIds.length === 0) return;
    await this.publisher.publish(this.USER_DISCONNECT_CHANNEL, JSON.stringify({ userIds }));
  }

  async subscribeToUserDisconnect(callback: (event: { userIds: string[] }) => void): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');
    const channel = this.USER_DISCONNECT_CHANNEL;
    if (!this.subscriptionCallbacks.has(channel)) this.subscriptionCallbacks.set(channel, []);
    this.subscriptionCallbacks.get(channel)!.push(callback);
    this.setupGlobalMessageHandler();
    if (!this.activeSubscriptions.has(channel)) {
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
    }
  }

  /** Room membership is per pod, like label-unread counts, so every pod hears it and emits locally. */
  async broadcastSdlcResourceChanged(event: SdlcResourceChangedEvent): Promise<void> {
    if (!this.publisher) throw new Error('Redis publisher not initialized');
    await this.publisher.publish(this.SDLC_RESOURCE_CHANGED_CHANNEL, JSON.stringify(event));
  }

  async subscribeToSdlcResourceChanged(callback: (event: SdlcResourceChangedEvent) => void): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');
    const channel = this.SDLC_RESOURCE_CHANGED_CHANNEL;
    if (!this.subscriptionCallbacks.has(channel)) this.subscriptionCallbacks.set(channel, []);
    this.subscriptionCallbacks.get(channel)!.push(callback);
    this.setupGlobalMessageHandler();
    if (!this.activeSubscriptions.has(channel)) {
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
    }
  }

  /**
   * Publish a live kanban-count change to every pod.
   *
   * Room membership for `ticket-counts:*` lives in each pod's in-memory Socket.IO
   * adapter, so `io.to(room).emit(...)` reaches only that pod's sockets. Fanning the
   * event out here — exactly as presence does — is what makes it cross pods.
   */
  async broadcastTicketCountsEvent(event: TicketCountsEvent): Promise<void> {
    if (!this.publisher) {
      logger.warn('[REDIS-TICKET-COUNTS] Redis publisher not initialized for ticket counts event');
      return;
    }

    try {
      const subscriberCount = await this.publisher.publish(
        this.TICKET_COUNTS_CHANNEL,
        JSON.stringify(event),
      );

      // Zero subscribers means no pod anywhere has setupTicketCountsSubscription running,
      // so this event — and every other one — reaches nobody. That is a deployment-level
      // failure, not a quiet no-op, so it is a warn rather than a debug.
      if (subscriberCount === 0) {
        logger.warn(
          `[REDIS-TICKET-COUNTS] Published ${event.operation} for ticket ${event.ticket.id} but NO pod is subscribed to ${this.TICKET_COUNTS_CHANNEL} — live counts are dead cluster-wide`,
        );
        return;
      }

      logger.debug(
        `[REDIS-TICKET-COUNTS] Published ${event.operation} for ticket ${event.ticket.id} (received by ${subscriberCount} subscribers)`,
      );
    } catch (error) {
      logger.error(
        `[REDIS-TICKET-COUNTS] Failed to publish ${event.operation} for ticket ${event.ticket.id}:`,
        error,
      );
    }
  }

  async subscribeToTicketCountsEvents(
    callback: (event: TicketCountsEvent) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = this.TICKET_COUNTS_CHANNEL;

    if (!this.subscriptionCallbacks.has(channel)) {
      this.subscriptionCallbacks.set(channel, []);
    }
    this.subscriptionCallbacks.get(channel)!.push(callback);

    this.setupGlobalMessageHandler();

    if (!this.activeSubscriptions.has(channel)) {
      logger.info(`[REDIS-TICKET-COUNTS] Subscribing to global ticket counts channel: ${channel}`);
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
    }
  }

  /**
   * Label-unread fan-out mirrors the ticket-counts bridge: room membership for
   * `label-unread-counts:channel:*` lives in each pod's in-memory Socket.IO
   * adapter, so publishing here is what makes worker-originated events (desk
   * auto-label automations, backfills) and other pods' writes reach every socket.
   */
  async broadcastLabelUnreadCountsEvent(event: LabelUnreadCountsEvent): Promise<void> {
    if (!this.publisher) {
      logger.warn('[REDIS-LABEL-UNREAD] Redis publisher not initialized for label unread counts event');
      return;
    }

    try {
      const subscriberCount = await this.publisher.publish(
        this.LABEL_UNREAD_COUNTS_CHANNEL,
        JSON.stringify(event),
      );

      if (subscriberCount === 0) {
        logger.warn(
          `[REDIS-LABEL-UNREAD] Published label unread update for channel ${event.channelId} but NO pod is subscribed to ${this.LABEL_UNREAD_COUNTS_CHANNEL} — live label counts are dead cluster-wide`,
        );
        return;
      }

      logger.debug(
        `[REDIS-LABEL-UNREAD] Published label unread update for channel ${event.channelId} (received by ${subscriberCount} subscribers)`,
      );
    } catch (error) {
      logger.error(
        `[REDIS-LABEL-UNREAD] Failed to publish label unread update for channel ${event.channelId}:`,
        error,
      );
    }
  }

  async subscribeToLabelUnreadCountsEvents(
    callback: (event: LabelUnreadCountsEvent) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = this.LABEL_UNREAD_COUNTS_CHANNEL;

    if (!this.subscriptionCallbacks.has(channel)) {
      this.subscriptionCallbacks.set(channel, []);
    }
    this.subscriptionCallbacks.get(channel)!.push(callback);

    this.setupGlobalMessageHandler();

    if (!this.activeSubscriptions.has(channel)) {
      logger.info(`[REDIS-LABEL-UNREAD] Subscribing to global label unread counts channel: ${channel}`);
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
    }
  }

  /**
   * Broadcast a presence event to all subscribers
   * Used when a user's status changes (online/away/offline) or status text/emoji updates
   */
  async broadcastPresenceEvent(event: PresenceEvent): Promise<void> {
    if (!this.publisher) {
      logger.warn('[REDIS-PRESENCE] Redis publisher not initialized for presence event');
      return;
    }

    try {
      const subscriberCount = await this.publisher.publish(this.PRESENCE_CHANNEL, JSON.stringify(event));
      logger.debug(`[REDIS-PRESENCE] Published ${event.status} event for user ${event.userId} (received by ${subscriberCount} subscribers)`);
    } catch (error) {
      logger.error('[REDIS-PRESENCE] Failed to publish presence event:', error);
    }
  }

  /**
   * Subscribe to presence events
   * Each API server subscribes once and broadcasts to all its connected clients
   */
  async subscribeToPresenceEvents(
    callback: (event: PresenceEvent) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = this.PRESENCE_CHANNEL;

    // Add callback to the list for this channel
    if (!this.subscriptionCallbacks.has(channel)) {
      this.subscriptionCallbacks.set(channel, []);
    }
    this.subscriptionCallbacks.get(channel)!.push(callback);

    // Ensure global message handler is set up
    this.setupGlobalMessageHandler();

    // Only subscribe to Redis if we haven't already
    if (!this.activeSubscriptions.has(channel)) {
      logger.info(`[REDIS-PRESENCE] Subscribing to global presence events channel: ${channel}`);
      await this.subscriber.subscribe(channel);
      this.activeSubscriptions.add(channel);
    }
  }

  /**
   * Unsubscribe from presence events
   */
  async unsubscribeFromPresenceEvents(
    callback?: (event: PresenceEvent) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = this.PRESENCE_CHANNEL;

    if (callback) {
      // Remove specific callback
      const callbacks = this.subscriptionCallbacks.get(channel) || [];
      const index = callbacks.indexOf(callback);
      if (index > -1) {
        callbacks.splice(index, 1);
        logger.debug(`[REDIS-PRESENCE] Removed callback from presence events channel: ${channel}`);
      }

      // If no more callbacks, unsubscribe from Redis
      if (callbacks.length === 0) {
        await this.unsubscribeFromChannel(channel);
      }
    } else {
      // Remove all callbacks and unsubscribe
      await this.unsubscribeFromChannel(channel);
      logger.debug(`[REDIS-PRESENCE] Unsubscribed from presence events channel: ${channel}`);
    }
  }

  // Unsubscribe from session messages
  async unsubscribeFromSessionMessages(
    sessionId: string,
    callback?: (message: ChatMessage) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = `session:${sessionId}:messages`;

    if (callback) {
      // Remove specific callback
      const callbacks = this.subscriptionCallbacks.get(channel) || [];
      const index = callbacks.indexOf(callback);
      if (index > -1) {
        callbacks.splice(index, 1);
        // logger.info(`🔴 [REDIS-UNSUB] Removed callback from channel: ${channel}`);
      }

      // If no more callbacks, unsubscribe from Redis
      if (callbacks.length === 0) {
        await this.unsubscribeFromChannel(channel);
      }
    } else {
      // Remove all callbacks and unsubscribe
      await this.unsubscribeFromChannel(channel);
    }
  }

  // Unsubscribe from session events
  async unsubscribeFromSessionEvents(
    sessionId: string,
    callback?: (event: SessionEvent) => void
  ): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    const channel = `session:${sessionId}:events`;

    if (callback) {
      // Remove specific callback
      const callbacks = this.subscriptionCallbacks.get(channel) || [];
      const index = callbacks.indexOf(callback);
      if (index > -1) {
        callbacks.splice(index, 1);
        // logger.info(`🔴 [REDIS-UNSUB] Removed callback from events channel: ${channel}`);
      }

      // If no more callbacks, unsubscribe from Redis
      if (callbacks.length === 0) {
        await this.unsubscribeFromChannel(channel);
      }
    } else {
      // Remove all callbacks and unsubscribe
      await this.unsubscribeFromChannel(channel);
    }
  }

  // Helper method to unsubscribe from a channel completely
  private async unsubscribeFromChannel(channel: string): Promise<void> {
    if (this.activeSubscriptions.has(channel)) {
      // logger.info(`🔴 [REDIS-UNSUB] Unsubscribing from channel: ${channel}`);
      await this.subscriber!.unsubscribe(channel);
      this.activeSubscriptions.delete(channel);
      this.subscriptionCallbacks.delete(channel);
    }
  }

  // Check if already subscribed to a channel
  isSubscribedTo(sessionId: string, type: 'messages' | 'events' = 'messages'): boolean {
    const channel = `session:${sessionId}:${type}`;
    return this.activeSubscriptions.has(channel);
  }

  // Get subscription stats for debugging
  getSubscriptionStats(): {
    activeChannels: string[];
    totalCallbacks: number;
  } {
    const totalCallbacks = Array.from(this.subscriptionCallbacks.values())
      .reduce((sum, callbacks) => sum + callbacks.length, 0);

    return {
      activeChannels: Array.from(this.activeSubscriptions),
      totalCallbacks
    };
  }

  // General pub/sub methods
  async subscribe(channel: string, callback: (data: any) => void): Promise<void> {
    if (!this.subscriber) throw new Error('Redis subscriber not initialized');

    await this.subscriber.subscribe(channel);

    this.subscriber.on('message', (receivedChannel, data) => {
      if (receivedChannel === channel) {
        try {
          const parsedData = JSON.parse(data);
          callback(parsedData);
        } catch (error) {
          // If JSON parsing fails, pass raw data
          callback(data);
        }
      }
    });
  }

  async publish(channel: string, data: any): Promise<void> {
    if (!this.publisher) throw new Error('Redis publisher not initialized');

    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    await this.publisher.publish(channel, payload);
  }

  // Utility methods
  async isHealthy(): Promise<boolean> {
    try {
      if (!this.redis) return false;
      await this.redis.ping();
      return true;
    } catch (error) {
      return false;
    }
  }

  // Cache methods for session data
  async cacheSessionData(sessionId: string, data: any, ttl?: number): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `session:${sessionId}:cache`;
    if (ttl !== undefined) {
      // With TTL - key expires after ttl seconds
      await this.redis.setex(key, ttl, JSON.stringify(data));
    } else {
      // No TTL - key persists until explicitly deleted (used for AWAY status)
      await this.redis.set(key, JSON.stringify(data));
    }
  }

  async getCachedSessionData(sessionId: string): Promise<any | null> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `session:${sessionId}:cache`;
    const data = await this.redis.get(key);
    return data ? JSON.parse(data) : null;
  }

  async deleteCachedSessionData(sessionId: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');

    const key = `session:${sessionId}:cache`;
    await this.redis.del(key);
  }

  // Hash operations for user status management
  async hset(key: string, field: string, value: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    await this.redis.hset(key, field, value);
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    if (!this.redis) throw new Error('Redis not initialized');
    return await this.redis.hgetall(key);
  }

  async hdel(key: string, field: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    await this.redis.hdel(key, field);
  }

  async expire(key: string, ttl: number): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    await this.redis.expire(key, ttl);
  }

  async del(key: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    await this.redis.del(key);
  }

  async exists(key: string): Promise<boolean> {
    if (!this.redis) throw new Error('Redis not initialized');
    const result = await this.redis.exists(key);
    return result === 1;
  }

  /**
   * Append a value to a Redis list using RPUSH.
   * Creates the list if it doesn't exist.
   */
  async rpush(key: string, value: string): Promise<void> {
    if (!this.redis) {
      logger.warn('[REDIS] Cannot rpush - Redis not initialized');
      return;
    }
    await this.redis.rpush(key, value);
  }

  /**
   * Prepend a value to a Redis list using LPUSH.
   * Creates the list if it doesn't exist.
   */
  async lpush(key: string, value: string): Promise<void> {
    if (!this.redis) {
      logger.warn('[REDIS] Cannot lpush - Redis not initialized');
      return;
    }
    await this.redis.lpush(key, value);
  }

  /**
   * Get all values from a Redis list.
   * Returns empty array if key doesn't exist.
   */
  async lrange(key: string, start: number = 0, end: number = -1): Promise<string[]> {
    if (!this.redis) {
      logger.warn('[REDIS] Cannot lrange - Redis not initialized');
      return [];
    }
    return await this.redis.lrange(key, start, end);
  }

  /**
   * Add member(s) to a Redis set using SADD.
   * Creates the set if it doesn't exist.
   * Returns number of elements added (0 if all already existed).
   */
  async sadd(key: string, ...members: string[]): Promise<number> {
    if (!this.redis) {
      logger.warn('[REDIS] Cannot sadd - Redis not initialized');
      return 0;
    }
    return await this.redis.sadd(key, ...members);
  }

  /**
   * Get all members of a Redis set using SMEMBERS.
   * Returns empty array if key doesn't exist.
   */
  async smembers(key: string): Promise<string[]> {
    if (!this.redis) {
      logger.warn('[REDIS] Cannot smembers - Redis not initialized');
      return [];
    }
    return await this.redis.smembers(key);
  }

  /**
   * Set a value at a specific index in a Redis list.
   * Returns 'OK' on success.
   */
  async lset(key: string, index: number, value: string): Promise<'OK'> {
    if (!this.redis) throw new Error('Redis not initialized');
    return await this.redis.lset(key, index, value);
  }

  /**
   * Set a key with optional TTL - does NOT modify the key (unlike cacheSessionData)
   * Use this for user status keys where we need to check existence later
   * Returns true if key was set, false if it already existed (when nx is true)
   */
  async set(key: string, value: string, ttlSeconds?: number, nx?: boolean): Promise<boolean> {
    if (!this.redis) throw new Error('Redis not initialized');
    if (nx) {
      // NX: only set if key does not exist
      if (ttlSeconds !== undefined) {
        const result = await this.redis.set(key, value, 'EX', ttlSeconds, 'NX');
        return result === 'OK';
      }
      const result = await this.redis.set(key, value, 'NX');
      return result === 'OK';
    } else {
      if (ttlSeconds !== undefined) {
        await this.redis.setex(key, ttlSeconds, value);
      } else {
        await this.redis.set(key, value);
      }
      return true;
    }
  }

  /**
   * Get a key value - does NOT modify the key
   */
  async get(key: string): Promise<string | null> {
    if (!this.redis) throw new Error('Redis not initialized');
    return await this.redis.get(key);
  }

  async setHashField(key: string, field: string, value: string, ttlSeconds: number): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    await this.redis.hset(key, field, value);
    await this.redis.expire(key, ttlSeconds);
  }

  // Get a specific field from a Redis hash
  async getHashField(key: string, field: string): Promise<string | null> {
    if (!this.redis) throw new Error('Redis not initialized');
    return await this.redis.hget(key, field);
  }
  // Get all fields from a Redis hash
  async getAllHashFields(key: string): Promise<Record<string, string>> {
    if (!this.redis) throw new Error('Redis not initialized');
    return await this.redis.hgetall(key);
  }

  // Delete a specific field from a Redis hash
  async deleteHashField(key: string, field: string | string[]): Promise<number> {
    if (!this.redis) throw new Error('Redis not initialized');
    
    if (Array.isArray(field)) {
      if (field.length === 0) return 0;
      return await this.redis.hdel(key, ...field);
    }
    
    return await this.redis.hdel(key, field);
  }

  // Zero Fallback Configuration
  async getZeroFallbackConfig(): Promise<{ fallbackEnabled: boolean; allowMutations: boolean; pollIntervalMs: number }> {
    if (!this.redis) throw new Error('Redis not initialized');
    const enabled = await this.redis.get('zero:fallback_enabled');
    const mutations = await this.redis.get('zero:allow_mutations');
    const pollInterval = await this.redis.get('zero:poll_interval_ms');
    return {
      fallbackEnabled: enabled === 'true',
      allowMutations: mutations === 'true',
      pollIntervalMs: pollInterval ? parseInt(pollInterval, 10) : 15000, // Default 15 seconds
    };
  }

  async setZeroFallbackConfig(config: { fallbackEnabled: boolean; allowMutations: boolean; pollIntervalMs: number }): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    await this.redis.set('zero:fallback_enabled', String(config.fallbackEnabled));
    await this.redis.set('zero:allow_mutations', String(config.allowMutations));
    await this.redis.set('zero:poll_interval_ms', String(config.pollIntervalMs));
  }

  private static readonly USER_HEADER_OVERRIDES_KEY = 'user-header-overrides';

  async getAllUserHeaderOverrides(): Promise<Record<string, Record<string, string>>> {
    if (!this.redis) throw new Error('Redis not initialized');
    const raw = await this.redis.hgetall(RedisService.USER_HEADER_OVERRIDES_KEY);
    const result: Record<string, Record<string, string>> = {};
    for (const [userId, json] of Object.entries(raw)) {
      try {
        result[userId] = JSON.parse(json);
      } catch {
        logger.warn(`[USER-HEADERS] Skipping corrupt override entry for user ${userId}`);
      }
    }
    return result;
  }

  async getUserHeaderOverrides(userId: string): Promise<Record<string, string>> {
    if (!this.redis) throw new Error('Redis not initialized');
    const json = await this.redis.hget(RedisService.USER_HEADER_OVERRIDES_KEY, userId);
    if (!json) return {};
    try {
      return JSON.parse(json);
    } catch {
      logger.warn(`[USER-HEADERS] Corrupt override entry for user ${userId}, treating as empty`);
      return {};
    }
  }

  async setUserHeaderOverrides(userId: string, headers: Record<string, string>): Promise<Record<string, string>> {
    if (!this.redis) throw new Error('Redis not initialized');
    const merged = { ...(await this.getUserHeaderOverrides(userId)), ...headers };
    await this.redis.hset(RedisService.USER_HEADER_OVERRIDES_KEY, userId, JSON.stringify(merged));
    return merged;
  }

  async removeUserHeaderOverrides(userId: string, headerNames?: string[]): Promise<Record<string, string>> {
    if (!this.redis) throw new Error('Redis not initialized');
    if (!headerNames || headerNames.length === 0) {
      await this.redis.hdel(RedisService.USER_HEADER_OVERRIDES_KEY, userId);
      return {};
    }
    const current = await this.getUserHeaderOverrides(userId);
    const toRemove = new Set(headerNames.map(name => name.toLowerCase()));
    const remaining: Record<string, string> = {};
    for (const [name, value] of Object.entries(current)) {
      if (!toRemove.has(name.toLowerCase())) remaining[name] = value;
    }
    if (Object.keys(remaining).length === 0) {
      await this.redis.hdel(RedisService.USER_HEADER_OVERRIDES_KEY, userId);
    } else {
      await this.redis.hset(RedisService.USER_HEADER_OVERRIDES_KEY, userId, JSON.stringify(remaining));
    }
    return remaining;
  }

  /**
   * Atomically get all items from a Redis list and delete the key if empty.
   * Uses Lua script to handle race conditions.
   * Returns null if key is empty or doesn't exist (and deletes it).
   */
 async fetchListAndCleanupIfEmpty(key: string, trackingSetKey?: string): Promise<string[] | null> {    if (!this.redis) {
      logger.warn('[REDIS] Cannot fetchListAndCleanupIfEmpty - Redis not initialized');
      return null;
    }

    const luaScript = `
      local data = redis.call('LRANGE', KEYS[1], 0, -1)
      if #data == 0 then
        redis.call('DEL', KEYS[1])
        if KEYS[2] then
          redis.call('SREM', KEYS[2], KEYS[1])
        end
        return nil
      end
      return data
    `;

    try {
      const keys = trackingSetKey ? [key, trackingSetKey] : [key];
      const result = await this.redis.eval(luaScript, keys.length, ...keys) as string[] | null;
      return result;
    } catch (error) {
      logger.error(`[REDIS] Lua script failed for key ${key}:`, error);
      throw error;
    }
  }

  /**
   * Atomically read all items from a Redis list, then always delete the key
   * and remove it from the tracking set
   * Use this when data should be consumed exactly once (e.g., syncing to GCS).
   * Returns null if the key is empty or doesn't exist.
   */
  async fetchListAndDelete(key: string, trackingSetKey?: string): Promise<string[] | null> {
    if (!this.redis) {
      logger.warn('[REDIS] Cannot fetchListAndDelete - Redis not initialized');
      return null;
    }

    const luaScript = `
      local data = redis.call('LRANGE', KEYS[1], 0, -1)
      redis.call('DEL', KEYS[1])
      if KEYS[2] then
        redis.call('SREM', KEYS[2], KEYS[1])
      end
      if #data == 0 then
        return nil
      end
      return data
    `;

    try {
      const keys = trackingSetKey ? [key, trackingSetKey] : [key];
      const result = await this.redis.eval(luaScript, keys.length, ...keys) as string[] | null;
      return result;
    } catch (error) {
      logger.error(`[REDIS] Lua script failed for key ${key}:`, error);
      throw error;
    }
  }

  // Getter for direct Redis access (use sparingly)
  getClient() {
    if (!this.redis) throw new Error('Redis not initialized');
    return this.redis;
  }

  // Assignment state backup management
  /**
   * Store user's assignment state backup in Redis
   * Stores state per group: { groupId: { onCall, isActiveForAssignment } }
   * Only stores groups where onCall === true OR isActiveForAssignment === true
   */
  async storeAssignmentStateBackup(
    userId: string,
    stateBackup: Record<string, { onCall: boolean; isActiveForAssignment: boolean }>
  ): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    const key = `assignment:state:backup:${userId}`;
    await this.redis.set(key, JSON.stringify(stateBackup));
    // No TTL - will be deleted manually when restored
  }

  /**
   * Get user's assignment state backup from Redis
   */
  async getAssignmentStateBackup(
    userId: string
  ): Promise<Record<string, { onCall: boolean; isActiveForAssignment: boolean }> | null> {
    if (!this.redis) throw new Error('Redis not initialized');
    const key = `assignment:state:backup:${userId}`;
    const data = await this.redis.get(key);
    if (!data) return null;
    logger.info(`📦 [ASSIGNMENT-STATE] Retrieved assignment state backup for user ${userId}:`, data);
    // logging for each group
    const parsedData = JSON.parse(data) as Record<string, { onCall: boolean; isActiveForAssignment: boolean }>;
    return parsedData;
  }

  /**
   * Delete user's assignment state backup from Redis
   */
  async deleteAssignmentStateBackup(userId: string): Promise<void> {
    if (!this.redis) throw new Error('Redis not initialized');
    const key = `assignment:state:backup:${userId}`;
    await this.redis.del(key);
  }
}

// Export singleton instance
export const redisService = new RedisService();
