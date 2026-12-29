import { Server as SocketIOServer, Socket } from 'socket.io';
import { NotificationDeliveryMethod, NotificationType, UserPresenceStatus } from '@xyne/shared';
import { notificationReceivedSocketEvent, openForClient, type UnreadableString } from '@xyne/spec';
import { Server as HttpServer } from 'http';

import { redisService, ChatMessage, PresenceEvent, OrgMemberEvent, TicketCountsEvent, LabelUnreadCountsEvent, SdlcResourceChangedEvent } from './redisService';
import { typingService, TypingUser } from './typingService';
import { userStatusService } from './userStatusService';
import { WebSocketWorkspaceGate, type WorkspaceSessionLogins } from './websocketWorkspaceGate';
// import { ConversationRepository } from '../database/repositories/conversationRepository';
import { logger } from '@/utils/logger';
import { authMiddleware } from '../middleware/auth';
import { notificationService } from '@/notification-service';
import { type NotificationData } from './notificationService';
import { presenceCleanupQueue } from '@/queues/presenceCleanupQueue';
import type { ActivityEventPayload } from './activityTrackingService';
import { repositories } from '@/database/repositories';
import { getUserIdentityData, identityRequest } from '@/bypassAcl/userServices';
import { db } from '@/database/client';
import { runInRequestContext } from '@/database/tenant/context';
import {
  findChannelForSocketData,
  findConversationForSocketData,
  isChannelParticipantForSocketData,
  notificationPreviewForSocket,
  loadSocketUserWithWorkspaceData,
  saveSocketActivityEventData,
  scheduleOfflineJobForSocketUser,
  transformPushForSocket,
  type SocketScope,
} from '@/bypassAcl/websocketServices';
import { authSessionService } from './authSessionService';
import { eventForWire } from '@/framework/unreadableEvent';
import { config } from '@/config/env';
import { readAgentProgress, type AgentProgressEntry } from './agentProgressService';
import {
  containsServerCiphertext,
  type TransitCaller,
} from '@/services/encryption';
import type { Parent } from '@/services/scopeParent';

/**
 * The record a pushed payload is about, which the internal calls made for its recipients name (their scope token's
 * parent): the message it carries (`messageId`), else its conversation. Either may sit on a nested `message`
 * (apps/core/ephemeralDelivery.ts). Undefined when it names neither.
 */
function pushedRecord(data: unknown): Parent | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { messageId, conversationId, message } = data as { messageId?: unknown; conversationId?: unknown; message?: unknown };
  const nested = (typeof message === 'object' && message !== null ? message : {}) as { messageId?: unknown; conversationId?: unknown };
  for (const id of [messageId, nested.messageId]) if (typeof id === 'string' && id) return { kind: 'message', id };
  for (const id of [conversationId, nested.conversationId]) if (typeof id === 'string' && id) return { kind: 'conversation', id };
  return undefined;
}

/**
 * The socket exit, as unwrapForWrite (zero/unreadableTransaction.ts) is the database write's:
 * an UnreadableString a socket event carries (an ephemeral bot message, never stored) as the
 * value it holds, right before the event is published. It goes through Redis to the sockets,
 * where emitPerRecipient re-encrypts storage ciphertext for each recipient's transit key.
 * Opened at door 3 (openForClient, @xyne/spec).
 */
export function openForSocket(value: UnreadableString): string {
  return openForClient(value);
}


interface AuthenticatedSocket extends Socket {
  userId: string;
  userEmail: string;
  userName: string;
  orgMemberId?: string;
  workspaceId?: string;
  workspaceName?: string;
  /**
   * auth_sessions.id of the device (the handshake JWT's `sid`); a token refresh keeps it.
   * Notifications reach the socket only for workspaces this session has entered. Absent on
   * tokens without a session (SDK device-flow tokens).
   */
  authSessionId?: string;
}

type TransitKeyedSocket = Socket & { authSessionId?: string; workspaceId?: string; userId?: string };

// interface JoinSessionData {
//   sessionId: string; // This will be channelId or conversationId
// }



interface SubscribeToChannelsData {
  channels: string[];
  conversations: string[];
}

interface AgentProgressSyncData {
  conversationIds: string[];
}

// Bounds per agent_progress_sync request and per remembered socket set — a client
// only asks for the conversations it is rendering, so these are generous.
const AGENT_PROGRESS_SYNC_MAX_IDS = 100;
const AGENT_PROGRESS_REMEMBERED_MAX_IDS = 200;
// Delay before replaying snapshots after the Redis subscriber reconnects, so the
// subscriber has re-subscribed its channels before we read state; an event published
// between the read and the re-subscribe would otherwise be missed.
const AGENT_PROGRESS_RESYNC_DELAY_MS = 1000;

// interface ChannelSubscriptionData {
//   sessionId: string;
// }

type TicketCountsRoomType = 'project' | 'board' | 'user' | 'group';

interface TicketCountsRoomSubscriptionData {
  room: string;
}

interface LabelUnreadCountsRoomSubscriptionData {
  room: string;
}

class WebSocketService {
  /**
   * The only room shape a client is allowed to subscribe to. Used on BOTH sides: the
   * subscribe handler rejects anything else, and the publish path warns when a derived
   * room would fail it — otherwise such a room is emitted to forever with no members and
   * no trace.
   */
  private static readonly TICKET_COUNTS_ROOM_PATTERN =
    /^ticket-counts:(project|board|user|group):[^:]+$/;
  private static readonly LABEL_UNREAD_COUNTS_ROOM_PATTERN = /^label-unread-counts:channel:[^:]+$/;

  private io: SocketIOServer | null = null;
  // Every send to a client goes through the gate, which checks the socket is authenticated in
  // the workspace the data belongs to (see websocketWorkspaceGate.ts).
  private gate = new WebSocketWorkspaceGate(() => this.io);
  // sessionId -> the workspace it was authorized in (the channel's own workspace, checked against
  // the socket's in canAccessChannel); deliveries to the session are scoped to it.
  private sessionWorkspaces = new Map<string, string>();
  // userId -> the user's workspace. A user row belongs to exactly one workspace, so it never changes.
  private userWorkspaces = new Map<string, string>();
  // label-unread-counts room -> its channel's workspace, set when a member's subscribe is verified.
  private labelUnreadCountsRoomWorkspaces = new Map<string, string>();
  // private conversationRepository: ConversationRepository;

  // Track per-socket subscriptions for user-driven subscription model
  private socketSubscriptions = new Map<string, Set<string>>(); // socketId -> Set<sessionId>
  private sessionSubscribers = new Map<string, Set<string>>(); // sessionId -> Set<socketId>

  // Track user event subscriptions
  private userEventSubscriptions = new Map<string, boolean>(); // userId -> hasSubscription

  private orgMemberEventSubscriptions = new Map<string, boolean>(); // orgMemberId -> hasSubscription
  private orgMemberSocketIds = new Map<string, Set<string>>(); // orgMemberId -> Set<socketId>
  private notificationHealthIntervals = new Map<string, ReturnType<typeof setInterval>>(); // socketId -> healthcheck interval
  // socketId -> conversationIds the client asked agent-progress snapshots for. Replayed
  // when the Redis subscriber reconnects: pub/sub events published during the outage are
  // lost while the socket itself stays connected, so the client can't detect the gap.
  private agentProgressSyncIds = new Map<string, Set<string>>();

  constructor() {
    // this.conversationRepository = new ConversationRepository();
  }

  initialize(httpServer: HttpServer): void {
    this.io = new SocketIOServer(httpServer, {
      path: '/api/socket.io/',
      cors: {
        origin: config.cors.origin,
        methods: ["GET", "POST"],
        credentials: true
      },
      // The handshake authenticates from cookies, and CORS headers only govern what a
      // page may *read* — they do not stop a browser from opening the socket. A browser
      // always sends Origin on a cross-site WebSocket handshake, so an Origin outside
      // the allow-list is refused before authentication. The list is the CORS origins
      // plus the app's own frontend (config.cors.origin), so a same-origin frontend
      // is accepted even if it is not a CORS entry. Native clients send no Origin and
      // are unaffected.
      allowRequest: (req, callback) => {
        const origin = req.headers.origin;
        if (origin && !config.cors.origin.includes(origin)) {
          logger.warn(`WebSocket handshake rejected from disallowed origin: ${origin}`);
          callback('Origin not allowed', false);
          return;
        }
        callback(null, true);
      },
      transports: ['websocket', 'polling'],
      // Ping/pong configuration to keep connection alive
      pingInterval: 5000, // Send ping every 5 seconds
      pingTimeout: 25000, // Wait 25 seconds for pong response before disconnecting
    });

    // Drop a label-unread-counts room's workspace with the room, so it is re-verified on the next join.
    this.io.of('/').adapter.on('delete-room', (room: string) => {
      this.labelUnreadCountsRoomWorkspaces.delete(room);
    });

    // Pub/sub messages published while the Redis subscriber was reconnecting are lost
    // without the client noticing — replay agent-progress state to this pod's sockets.
    redisService.onSubscriberReconnect(() => this.resyncAgentProgress());

    // Authentication middleware - reuse Express auth logic
    this.io.use(async (socket, next) => {
      try {
        // Extract token same way as Express routes expect it
        const authHeader = socket.handshake.auth.token ?
          `Bearer ${socket.handshake.auth.token}` :
          socket.handshake.headers.authorization;

        // Build headers object same as Express requests
        const headers: any = {
          authorization: authHeader,
          ...socket.handshake.headers
        };

        // Only this key: handshake.auth is client data and must not override Envoy's x-xyne-* headers.
        const workspaceId = socket.handshake.auth['x-workspace-id'];
        if (workspaceId) headers['x-workspace-id'] = workspaceId;

        // Parse cookies from socket handshake (cookie-parser not available for socket.io)
        const cookies: Record<string, string> = {};
        const cookieHeader = socket.handshake.headers.cookie;
        if (cookieHeader) {
          cookieHeader.split(';').forEach(cookie => {
            const [name, value] = cookie.trim().split('=');
            if (name && value) {
              cookies[name] = decodeURIComponent(value);
            }
          });
        }

        // Create Express-compatible request object
        const req = {
          headers,
          cookies, // Add parsed cookies
          ip: socket.handshake.address,
          hostname: socket.handshake.headers.host?.split(':')[0] || 'unknown',
          get: (header: string) => headers[header.toLowerCase()],
          method: 'GET',
          path: '/api/socket.io/'
        } as any;

        // Create Express-compatible response object
        const res = {
          status: (code: number) => ({
            json: (data: any) => {
              logger.warn(`WebSocket auth failed with ${code}: ${data.message}`);
              next(new Error(data.message || 'Authentication failed'));
            }
          }),
          cookie: () => { },
          setHeader: () => { } // Ignore headers for WebSocket
        } as any;

        // Create Express-compatible next function
        const expressNext = (error?: any) => {
          if (error) {
            next(error);
            return;
          }

          if (req.user) {
            // Attach user info to socket same as Express attaches to req
            (socket as any).userId = req.user.id;
            (socket as any).userEmail = req.user.email;
            (socket as any).userName = req.user.displayName || req.user.name;
            (socket as any).user = req.user;
            (socket as any).authSessionId = req.user.sid;
            (socket as any).orgMemberId = req.user.memberId;
            // The token's workspace: socket handlers run with no request context, so every DB check
            // they make is scoped to it (see bypassAcl/websocketServices).
            (socket as any).workspaceId = req.user.workspaceId;

            logger.info(`WebSocket authenticated: ${req.user.email} (${req.user.id})`);
            logger.info(`Socket ${socket.id} assigned user: ${req.user.name} (${req.user.email})`);
            next();
          } else {
            next(new Error('Authentication failed: No user data'));
          }
        };

        // Use same auth middleware as Express routes
        await authMiddleware.authenticate(req, res, expressNext);

      } catch (error) {
        logger.error('WebSocket authentication error:', error);
        next(new Error('Authentication failed'));
      }
    });

    // Handle connections
    this.io.on('connection', (socket) => {
      this.handleConnection(socket as AuthenticatedSocket);
    });

    this.setupZeroFallbackConfigSubscription();


    // Setup global presence subscription (for multi-server support)
    this.setupPresenceSubscription();

    void this.setupTicketCountsSubscription();

    void this.setupLabelUnreadCountsSubscription();

    void redisService
      .subscribeToSdlcResourceChanged(({ workspaceId, kind }: SdlcResourceChangedEvent) => {
        this.gate.sendToRoom(`sdlc-resources:${workspaceId}`, workspaceId, 'sdlc_resource_changed', { kind });
      })
      .catch((error) => logger.error('[SDLC-RESOURCES] Subscription setup failed:', error));

    // A deactivated or removed member's open sockets would otherwise keep receiving pushes: the
    // handshake token is allowed to outlive its expiry and nothing re-checks the user.
    void redisService
      .subscribeToUserDisconnect(({ userIds }) => {
        for (const userId of userIds ?? []) {
          this.io?.in(`user:${userId}`).disconnectSockets(true);
        }
      })
      .catch((error) => logger.error('[USER-DISCONNECT] Subscription setup failed:', error));

    // The token is only verified at the handshake, so a logout closes the session's open sockets.
    void redisService
      .consumeAuthSessionsRevoked((sessionIds) => this.disconnectRevokedSessions(sessionIds))
      .catch((error) => logger.error('[AUTH-REVOKED] Revoked-sessions reader failed:', error));

    logger.info('WebSocket server initialized');
  }

  /**
   * Helper to detect platform from socket headers
   */
  private getPlatformFromSocket(socket: AuthenticatedSocket): string {
    const userAgent = socket.handshake.headers['user-agent']?.toLowerCase() || '';
    
    if (userAgent.includes('electron')) {
      return 'electron';
    }

    if (userAgent.includes('android')) {
      return 'android';
    }
    
    if (
      userAgent.includes('iphone') || 
      userAgent.includes('ipad') || 
      userAgent.includes('ios')
    ) {
      return 'ios';
    }

    // Default to web
    return 'web';
  }

  private async handleConnection(socket: AuthenticatedSocket): Promise<void> {
    const { userId, userEmail, userName } = socket;

    logger.info(`🔌 [CONNECT] User ${userEmail} connected via WebSocket (Socket ID: ${socket.id})`);

    // The client sees `connect` before the awaited setup below finishes, and an event with
    // no handler yet is dropped silently. Clients (re)subscribe on `connect`, so these two
    // handlers are registered now and wait for setup — they need socket.workspaceId, which
    // setup resolves. Handlers queued on the same promise resume in arrival order.
    let markSetupDone!: () => void;
    const setupDone = new Promise<void>((resolve) => {
      markSetupDone = resolve;
    });
    const afterSetup = <T>(handler: (data: T) => Promise<void>) => async (data: T): Promise<void> => {
      await setupDone;
      // Disconnected meanwhile: handleDisconnection already cleaned up — don't subscribe a dead socket.
      if (socket.disconnected) return;
      await handler(data);
    };

    // Channel subscriptions (XYNE-17679): re-enabled WITH authorization.
    // handleBulkSubscription verifies channel-participant + workspace access for every
    // requested channel/conversation before subscribing, and caps sessions per request.
    // This powers real-time typing indicators and agent-progress (via session_activity).
    socket.on('subscribe_to_channels', afterSetup((data: SubscribeToChannelsData) => this.handleBulkSubscription(socket, data)));

    // Agent-progress snapshot (XYNE-65672): the client asks for the current state of the
    // conversations it renders whenever it may have missed live events (after a subscribe
    // ack, a reconnect, or the tab becoming visible). Replaces HTTP rehydrate + polling.
    socket.on('agent_progress_sync', afterSetup((data: AgentProgressSyncData) => this.handleAgentProgressSync(socket, data)));

    // Only sockets with an SDLC or Library page open get resource pushes; the room is the socket's own workspace.
    socket.on('subscribe_to_sdlc_resources', afterSetup(async () => {
      if (socket.workspaceId) socket.join(`sdlc-resources:${socket.workspaceId}`);
    }));
    socket.on('unsubscribe_from_sdlc_resources', afterSetup(async () => {
      if (socket.workspaceId) socket.leave(`sdlc-resources:${socket.workspaceId}`);
    }));

    // A revoked auth session's sockets are closed through this room (disconnectRevokedSessions).
    // Checked once more after joining: a logout between the handshake's check and the join was
    // published before this socket was in the room.
    if (socket.authSessionId) {
      const authSessionId = socket.authSessionId;
      socket.join(this.authSessionRoom(authSessionId));
      // The handshake set these from the verified token.
      const owner = { sub: userId, workspaceId: socket.workspaceId!, memberId: socket.orgMemberId! };
      if (await authSessionService.isSessionRevoked(authSessionId, owner)) {
        logger.warn(`🔌 [CONNECT] Auth session ${authSessionId} was revoked during the handshake; disconnecting socket ${socket.id}`);
        socket.disconnect(true);
        // Nothing was set up yet; release the queued handlers, which see the socket is gone.
        markSetupDone();
        return;
      }
    }

    // Cancel any pending offline job (user reconnected within grace period)
    const wasPendingOffline = await presenceCleanupQueue.cancelOfflineJob(userId);
    if (wasPendingOffline) {
      logger.info(`🔌 [CONNECT] User ${userEmail} reconnected within grace period`);
    }

    // Detect platform
    const platform = this.getPlatformFromSocket(socket);

    // Add user connection to Redis with platform info
    await redisService.addUserConnection(userId, socket.id, platform);

    socket.join(`user:${userId}`);

    // Inbound-event budget of one socket. Over it, the first event of a window writes one log line.
    // With NEW_RATE_LIMIT_ENFORCE=true its events are then refused until the window ends, and the
    // client is told once how long to wait: a refused subscribe is lost, so it reconnects after that.
    // (An error passed to next() stays on the server; socket.io does not send it to the client.)
    let evtCount = 0;
    let evtWindowStart = Date.now();
    let evtWindowLogged = false;
    const SOCKET_EVT_LIMIT = 300;
    const SOCKET_EVT_WINDOW_MS = 10_000;
    socket.use((_packet, next) => {
      const now = Date.now();
      if (now - evtWindowStart > SOCKET_EVT_WINDOW_MS) {
        evtWindowStart = now;
        evtCount = 0;
        evtWindowLogged = false;
      }
      if (++evtCount <= SOCKET_EVT_LIMIT) return next();

      const enforce = config.rateLimit.enforceNew;
      if (!evtWindowLogged) {
        evtWindowLogged = true;
        const message = `[WS-EVT-OBSERVE] Socket ${socket.id} (user ${userId}) exceeded ${SOCKET_EVT_LIMIT} events in ${SOCKET_EVT_WINDOW_MS}ms (${enforce ? 'enforced' : 'not enforced'})`;
        if (enforce) {
          logger.error(message);
          this.gate.sendRateLimited(socket, evtWindowStart + SOCKET_EVT_WINDOW_MS - now);
        } else {
          logger.warn(message);
        }
      }
      next(enforce ? new Error('rate_limited') : undefined);
    });

    // Debug: Check connections after adding
    const userConnections = await redisService.getUserConnections(userId);
    logger.info(`🔌 [CONNECT] User ${userId} now has ${userConnections.length} connections: [${userConnections.join(', ')}]`);

    // Subscribe to user-specific events (only once per user across all their connections)
    await this.setupUserEventSubscription(userId);

    // Register for cross-workspace broadcast
    try {
      const scope = this.socketScope(socket);
      const userWithWorkspace = scope ? await loadSocketUserWithWorkspaceData(scope) : null;

      // Resolve the socket's workspace independently of org-membership. WS channel/
      // conversation access is keyed on socket.workspaceId, so a user with a home
      // workspace but no orgMemberId (pre-onboarding / guest / service user) must
      // still get workspaceId set. Only the cross-workspace broadcast registration
      // below is org-member-scoped.
      if (userWithWorkspace?.workspaceId) {
        socket.workspaceId = userWithWorkspace.workspaceId;
        socket.workspaceName = userWithWorkspace.workspace?.name;
      }

      if (userWithWorkspace?.orgMemberId) {
        socket.orgMemberId = userWithWorkspace.orgMemberId;

        await redisService.addOrgMemberConnection(userWithWorkspace.orgMemberId, socket.id, platform);
        await this.setupOrgMemberEventSubscription(userWithWorkspace.orgMemberId);

        if (!this.orgMemberSocketIds.has(userWithWorkspace.orgMemberId)) {
          this.orgMemberSocketIds.set(userWithWorkspace.orgMemberId, new Set());
        }
        this.orgMemberSocketIds.get(userWithWorkspace.orgMemberId)!.add(socket.id);
        this.startOrgMemberConnectionHealthcheck(socket);
      } else {
        logger.warn(`🔌 [CONNECT] User ${userId} has no orgMemberId; skipping cross-workspace broadcast registration`);
      }
    } catch (error) {
      logger.error(`🔌 [CONNECT] Failed to register orgMember mapping for user ${userId}:`, error);
    }

      // Set user status to ONLINE automatically on connect (unless status is AWAY)
      try {
        // Presence is per workspace: a socket without one neither publishes nor receives it.
        const presenceWorkspaceId = socket.workspaceId;
        if (!presenceWorkspaceId) {
          throw new Error(`socket ${socket.id} has no workspace; skipping presence`);
        }
        socket.join(this.presenceRoom(presenceWorkspaceId));

        // Check current status in Redis (source of truth for online/away/offline)
        const currentStatus = await userStatusService.getUserStatus(userId, presenceWorkspaceId);
        
        // Only auto-set ONLINE if user is not AWAY
        if (!currentStatus || currentStatus.status !== 'AWAY') {
          const onlineUsers = await userStatusService.setUserStatus(
            userId,
            presenceWorkspaceId,
            UserPresenceStatus.ONLINE
          );
          // Send initial state directly to connecting socket (broadcast may race with socket setup)
          this.gate.sendToSocket(socket, presenceWorkspaceId, 'user_status_sync', {
            onlineUsers,
          });

          logger.info(`👤 [USER-STATUS] User ${userName || userEmail} is now ONLINE`);
        } else {
          // User is AWAY - don't change status, but still send them the current state
          const onlineUsers = await userStatusService.getOnlineUsers(presenceWorkspaceId);
          this.gate.sendToSocket(socket, presenceWorkspaceId, 'user_status_sync', {
            onlineUsers,
          });
          logger.info(`👤 [USER-STATUS] User ${userName || userEmail} remains AWAY on connect, sent current state`);
        }
      } catch (error) {
        logger.error('❌ [USER-STATUS] Error setting user online status:', error);
      }

    // SECURITY (secops): 'join_session'/'leave_session' handlers are disabled.
    // handleJoinSession joined `session:<id>` rooms with entity-existence as the ONLY gate
    // (no participant-membership or workspaceId check), so any authenticated socket could
    // join the room of a private channel/DM/conversation in any workspace and receive
    // broadcastToSession() message content in real time (cross-workspace broken access control).
    // No client emits these events (chat delivery is handled by Zero), so disabling the entry
    // point closes the hole without breaking any feature. The handler methods are kept below,
    // unreachable — re-enabling MUST first add a membership + workspaceId authorization check.
    // // Handle joining sessions
    // socket.on('join_session', async (data: JoinSessionData) => {
    //   await this.handleJoinSession(socket, data);
    // });

    // // Handle leaving sessions
    // socket.on('leave_session', async (data: JoinSessionData) => {
    //   await this.handleLeaveSession(socket, data);
    // });



    // Handle marking channel as viewed
    socket.on('mark_channel_viewed', async (data: { channelId: string; conversationId: string }) => {
      await this.handleMarkChannelViewed(socket, data);
    });

    // Handle typing indicators
    socket.on('typing_start', async (data: { sessionId: string }) => {
      logger.info("sessionId rrrr", data.sessionId);
      await this.handleTypingStart(socket, data.sessionId);
    });

    socket.on('typing_stop', async (data: { sessionId: string }) => {
      await this.handleTypingStop(socket, data.sessionId);
    });

    // subscribe_to_channels / agent_progress_sync / sdlc resource rooms are registered at the top of this method.
    markSetupDone();

    // Single-channel add/remove subscription events remain disabled — no client emits
    // them; re-enabling would require the same authorization as handleBulkSubscription.
    // socket.on('add_channel_subscription', async (data: ChannelSubscriptionData) => {
    //   await this.handleAddSubscription(socket, data);
    // });
    // socket.on('remove_channel_subscription', async (data: ChannelSubscriptionData) => {
    //   await this.handleRemoveSubscription(socket, data);
    // });

    // Handle notification acknowledgments
    socket.on('notification_acknowledged', async (data: { notificationId: string }) => {
      await this.handleNotificationAcknowledgment(socket, data);
    });

    socket.on('sos_alert_acknowledged', async (data: { alertId: string }) => {
      await this.handleSosAlertAcknowledgment(socket, data);
    });

    socket.on('sos_alerts_sync', async (data: { alertIds: string[] }) => {
      await this.handleSosAlertsSync(socket, data);
    });

    // Handle ticket count room subscription
    socket.on('subscribe_to_ticket_counts', async (data: TicketCountsRoomSubscriptionData) => {
      await this.handleTicketCountsSubscription(socket, data.room);
    });

    // Handle ticket count room unsubscription
    socket.on('unsubscribe_from_ticket_counts', (data: TicketCountsRoomSubscriptionData) => {
      this.handleTicketCountsUnsubscription(socket, data.room);
    });

    // Handle label unread count room subscription (desk label badges)
    socket.on('subscribe_to_label_unread_counts', (data: LabelUnreadCountsRoomSubscriptionData) => {
      void this.handleLabelUnreadCountsSubscription(socket, data?.room);
    });

    // Handle label unread count room unsubscription
    socket.on('unsubscribe_from_label_unread_counts', (data: LabelUnreadCountsRoomSubscriptionData) => {
      this.handleLabelUnreadCountsUnsubscription(socket, data.room);
    });

    // Handle user status update (ONLINE/AWAY/OFFLINE)
    socket.on('update_status', async (data: { status: 'ONLINE' | 'AWAY' | 'OFFLINE' }) => {
      await this.handleUpdateStatus(socket, data.status);
    });

    // Handle request for current presence state (client may have missed initial broadcast)
    socket.on('request_presence_state', async () => {
      try {
        if (!socket.workspaceId) return;
        const onlineUsers = await userStatusService.getOnlineUsers(socket.workspaceId);
        this.gate.sendToSocket(socket, socket.workspaceId, 'user_status_sync', {
          onlineUsers,
        });
      } catch (error) {
        logger.error('❌ [PRESENCE] Error handling request_presence_state:', error);
      }
    });

    // Handle user activity events (for analytics tracking)
    socket.on('user_activity_event', (event: ActivityEventPayload) => {
      // Attribute the event to the authenticated socket user, never the
      // client-supplied user_id.
      if (!socket.userId) return;
      const authoredEvent: ActivityEventPayload = { ...event, user_id: socket.userId };
      const scope = this.socketScope(socket);
      if (!scope) return;
      // Fire and forget - non-blocking
      saveSocketActivityEventData(scope, authoredEvent).catch(error => {
        logger.error('Error saving activity event from WebSocket:', {
          userId: authoredEvent.user_id,
          sessionId: authoredEvent.session_id,
          eventCategory: authoredEvent.event_category,
          eventName: authoredEvent.event_name,
          error,
        });
      });
    });

    // Handle disconnection
    socket.on('disconnect', async () => {
      logger.info(`🔌 [DISCONNECT] Socket ${socket.id} (user: ${socket.userId}) disconnecting...`);
      await this.handleDisconnection(socket);
    });

    // Add debugging for when socket leaves rooms
    socket.on('disconnecting', () => {
      logger.info(`🔌 [DISCONNECTING] Socket ${socket.id} (user: ${socket.userId}) is disconnecting...`);
      logger.info(`🔌 [DISCONNECTING] Socket was in rooms:`, Array.from(socket.rooms));
    });
  }
  private startOrgMemberConnectionHealthcheck(socket: AuthenticatedSocket): void {
    const orgMemberId = socket.orgMemberId;
    if (!orgMemberId) return;

    this.stopOrgMemberConnectionHealthcheck(socket.id);

    const interval = setInterval(async () => {
      const currentOrgMemberId = socket.orgMemberId;
      if (!currentOrgMemberId) {
        this.stopOrgMemberConnectionHealthcheck(socket.id);
        return;
      }

      const healthy = socket.connected === true && this.io?.sockets.sockets.has(socket.id) === true;
      if (healthy) {
        try {
          await redisService.addOrgMemberConnection(currentOrgMemberId, socket.id, this.getPlatformFromSocket(socket));
        } catch (error) {
          logger.error(`🔌 [ORGMEMBER-HEALTH] Failed to refresh notification socket TTL for ${socket.id}:`, error);
        }
        return;
      }

      this.stopOrgMemberConnectionHealthcheck(socket.id);

      try {
        await this.handleDisconnection(socket);
      } catch (error) {
        logger.error(`🔌 [ORGMEMBER-HEALTH] Failed unhealthy socket cleanup for ${socket.id}:`, error);
      }
    }, 15 * 60 * 1000);

    interval.unref?.();
    this.notificationHealthIntervals.set(socket.id, interval);
  }

  private stopOrgMemberConnectionHealthcheck(socketId: string): void {
    const interval = this.notificationHealthIntervals.get(socketId);
    if (!interval) return;

    clearInterval(interval);
    this.notificationHealthIntervals.delete(socketId);
  }

  // private async handleJoinSession(socket: AuthenticatedSocket, data: JoinSessionData): Promise<void> {
  //   try {
  //     const { sessionId } = data; // This is either channelId or conversationId
  //     const { userId } = socket;

  //     logger.info(`🎯 [JOIN-SESSION] handleJoinSession called:`, {
  //       socketId: socket.id,
  //       userId,
  //       sessionId,
  //       userEmail: socket.userEmail
  //     });

  //     logger.info(`Attempting to join session: ${sessionId} for user: ${userId}`);

  //     // Try to find as channel first, then as conversation
  //     let isChannel = false;

  //     let entity = null;

  //     // First, try to find as a channel
  //     logger.info(`Searching for channel with ID: ${sessionId}`);
  //     entity = await this.channelRepository.findById(sessionId);

  //     if (entity) {
  //       isChannel = true;
  //       logger.info(`Found channel: ${entity.name}`);
  //     } else {
  //       // Not a channel, try as a conversation
  //       logger.info(`Searching for conversation with ID: ${sessionId}`);
  //       entity = await this.conversationRepository.findById(sessionId);

  //       if (entity) {

  //         logger.info(`Found conversation: ${entity.conversationId}`);
  //       }
  //     }

  //     if (!entity) {
  //       logger.warn(`No channel or conversation found for sessionId: ${sessionId}`);
  //       socket.emit('error', { message: 'Channel or conversation not found' });
  //       return;
  //     }

  //     // Join socket room (using same format for compatibility)
  //     logger.info(`🎯 [JOIN-SESSION] Joining socket to room: session:${sessionId}`);
  //     await socket.join(`session:${sessionId}`);
  //     logger.info(`🎯 [JOIN-SESSION] Socket successfully joined room: session:${sessionId}`);

  //     // Add to Redis tracking
  //     logger.info(`🎯 [JOIN-SESSION] Adding to Redis tracking...`);
  //     try {
  //       await redisService.subscribeToSession(sessionId, socket.id);
  //       await redisService.addParticipantToSession(sessionId, userId);
  //       logger.info(`🎯 [JOIN-SESSION] Successfully added to Redis tracking`);
  //     } catch (redisError) {
  //       logger.error(`🎯 [JOIN-SESSION] ❌ Redis tracking failed:`, redisError);
  //       // Continue even if Redis fails - socket.io room should still work
  //     }

  //     // Notify other participants
  //     socket.to(`session:${sessionId}`).emit('user_joined', {
  //       sessionId,
  //       userId,
  //       timestamp: new Date()
  //     });

  //     // Confirm join to user
  //     logger.info(`🎯 [JOIN-SESSION] Sending session_joined confirmation to user`);
  //     socket.emit('session_joined', {
  //       sessionId,
  //       participants: isChannel ? [] : [], // TODO: Get actual participants from channel/conversation
  //       timestamp: new Date()
  //     });

  //     const entityType = isChannel ? 'channel' : 'conversation';
  //     logger.info(`🎯 [JOIN-SESSION] ✅ User ${userId} successfully joined ${entityType} ${sessionId}`);
  //     logger.info(`User ${userId} joined ${entityType} ${sessionId}`);
  //   } catch (error) {
  //     logger.error(`🎯 [JOIN-SESSION] ❌ Error in handleJoinSession:`, {
  //       sessionId: data.sessionId,
  //       userId: socket.userId,
  //       error: error instanceof Error ? error.message : error
  //     });
  //     logger.error('Error handling join session:', error);
  //     socket.emit('error', { message: 'Failed to join session' });
  //   }
  // }

  // private async handleLeaveSession(socket: AuthenticatedSocket, data: JoinSessionData): Promise<void> {
  //   try {
  //     const { sessionId } = data;
  //     const { userId } = socket;

  //     // Leave socket room
  //     await socket.leave(`session:${sessionId}`);

  //     // Remove from Redis tracking
  //     await redisService.unsubscribeFromSession(sessionId, socket.id);
  //     await redisService.removeParticipantFromSession(sessionId, userId);

  //     // Notify other participants
  //     socket.to(`session:${sessionId}`).emit('user_left', {
  //       sessionId,
  //       userId,
  //       timestamp: new Date()
  //     });

  //     // Confirm leave to user
  //     socket.emit('session_left', {
  //       sessionId,
  //       timestamp: new Date()
  //     });

  //     logger.info(`User ${userId} left session ${sessionId}`);
  //   } catch (error) {
  //     logger.error('Error handling leave session:', error);
  //     socket.emit('error', { message: 'Failed to leave session' });
  //   }
  // }


  private async handleMarkChannelViewed(socket: AuthenticatedSocket, data: { channelId: string; conversationId: string }): Promise<void> {
    try {
      const { channelId, conversationId } = data;
      const { userId } = socket;

      // Update database
      const { unreadService } = await import('./unreadService');
      await unreadService.markChannelAsViewed(channelId, userId, conversationId);

      // Broadcast to user's other connected clients
      await this.broadcastToUser(userId, 'channel_viewed', {
        channelId,
        conversationId,
        timestamp: new Date()
      });

      logger.info(`User ${userId} marked channel ${channelId} as viewed`);
    } catch (error) {
      logger.error('Error handling mark channel viewed:', error);
    }
  }

  private async handleTypingStart(socket: AuthenticatedSocket, sessionId: string): Promise<void> {
    try {
      const { userId, userName, userEmail } = socket;

      logger.info(`🔍 [TYPING-DEBUG] Socket ${socket.id} - User ${userName} (${userEmail}) [ID: ${userId}] started typing in session: ${sessionId}`);

      // Create typing user object
      const typingUser: TypingUser = {
        userId,
        userName: userName || 'Unknown User',
        userEmail
      };

      // Determine if this is a channel or conversation
      const isChannel = await this.isChannelSession(socket, sessionId);

      // Only broadcast typing if the socket user can access the target
      // channel/conversation (same check as subscribe_to_channels).
      const canAccess = isChannel
        ? await this.canAccessChannel(socket, sessionId)
        : await this.canAccessConversation(socket, sessionId);
      if (!canAccess) {
        logger.warn(`[TYPING] Unauthorized typing event by user ${socket.userId} in session ${sessionId}`);
        return;
      }

      let allTypingUsers: TypingUser[] = [];

      if (isChannel) {
        // Handle channel typing
        allTypingUsers = await typingService.startTypingInChannel(sessionId, typingUser);
      } else {
        // Handle conversation typing
        allTypingUsers = await typingService.startTypingInConversation(sessionId, typingUser);
      }

      // Use Redis-only for all typing events (both same-pod and cross-pod)
      await typingService.broadcastTypingUpdate(sessionId, allTypingUsers, isChannel, 'typing_start');

      logger.info(`Typing users in ${sessionId}: ${allTypingUsers.map(u => u.userName).join(', ')}`);
    } catch (error) {
      logger.error('Error handling typing start:', error);
    }
  }

  private async handleTypingStop(socket: AuthenticatedSocket, sessionId: string): Promise<void> {
    try {
      const { userId, userName } = socket;

      logger.info(`User ${userName} stopped typing in session: ${sessionId}`);

      // Determine if this is a channel or conversation
      const isChannel = await this.isChannelSession(socket, sessionId);

      // Only broadcast typing if the socket user can access the target
      // channel/conversation (same check as subscribe_to_channels).
      const canAccess = isChannel
        ? await this.canAccessChannel(socket, sessionId)
        : await this.canAccessConversation(socket, sessionId);
      if (!canAccess) {
        logger.warn(`[TYPING] Unauthorized typing event by user ${socket.userId} in session ${sessionId}`);
        return;
      }

      let allTypingUsers: TypingUser[] = [];

      if (isChannel) {
        // Handle channel typing
        allTypingUsers = await typingService.stopTypingInChannel(sessionId, userId);
      } else {
        // Handle conversation typing
        allTypingUsers = await typingService.stopTypingInConversation(sessionId, userId);
      }

      // Use Redis-only for all typing events (both same-pod and cross-pod)
      await typingService.broadcastTypingUpdate(sessionId, allTypingUsers, isChannel, 'typing_stop');

      logger.info(`Typing users in ${sessionId}: ${allTypingUsers.map(u => u.userName).join(', ')}`);
    } catch (error) {
      logger.error('Error handling typing stop:', error);
    }
  }

  /**
   * Handle user status update (ONLINE/AWAY/OFFLINE)
   * Called when user manually changes their status via the UI
   */
  private async handleUpdateStatus(socket: AuthenticatedSocket, status: 'ONLINE' | 'AWAY' | 'OFFLINE'): Promise<void> {
    try {
      const { userId, userName, userEmail, workspaceId } = socket;
      
      logger.info(`[UPDATE-STATUS] User ${userName || userEmail} requested status change to ${status}`);
      if (!workspaceId) {
        throw new Error(`socket ${socket.id} has no workspace`);
      }
      
      // Update status in Redis and broadcast to the user's workspace
      await userStatusService.setUserStatus(userId, workspaceId, status as UserPresenceStatus);
      
      // Send confirmation directly to the user who changed their status
      this.gate.sendToSocket(socket, workspaceId, 'user_status_updated', {
        userId,
        status,
        onlineUsers: [], // Fallback for backwards compatibility with old frontend clients
      });
      
      logger.info(`[UPDATE-STATUS] User ${userName || userEmail} status updated to ${status}`);
    } catch (error) {
      logger.error('[UPDATE-STATUS] Error updating user status:', error);
      this.gate.sendError(socket, 'error', 'Failed to update status');
    }
  }

  /**
   * Helper method to determine if a session ID belongs to a channel or conversation
   */
  /** The socket's verified user and workspace, the scope for every DB read a handler makes. Null when unknown. */
  private socketScope(socket: AuthenticatedSocket): SocketScope | null {
    return socket.userId && socket.workspaceId ? { userId: socket.userId, workspaceId: socket.workspaceId } : null;
  }

  private async isChannelSession(socket: AuthenticatedSocket, sessionId: string): Promise<boolean> {
    try {
      const scope = this.socketScope(socket);
      if (!scope) return false;
      const channel = await findChannelForSocketData(scope, sessionId);
      return !!channel;
    } catch (error) {
      logger.error(`Error checking if session ${sessionId} is a channel:`, error);
      return false;
    }
  }

  private async handleDisconnection(socket: AuthenticatedSocket): Promise<void> {
    try {
      const { userId, userEmail, userName } = socket;

      logger.info(`🔌 [DISCONNECT] Socket ${socket.id} disconnecting for user ${userName || userEmail} (${userId})`);

      this.stopOrgMemberConnectionHealthcheck(socket.id);

      // Clean up channel subscriptions for this socket
      await this.clearSocketSubscriptions(socket.id);
      this.agentProgressSyncIds.delete(socket.id);
      logger.info(`🧹 [DISCONNECT] Cleaned up subscriptions for socket ${socket.id}`);

      // Remove user connection from Redis
      await redisService.removeUserConnection(userId, socket.id);


      // Unsubscribe from the org-member Redis channel when this pod has no
      // remaining sockets for the org member.
      if (socket.orgMemberId) {
        await redisService.removeOrgMemberConnection(socket.orgMemberId, socket.id);

        const socketIds = this.orgMemberSocketIds.get(socket.orgMemberId);
        if (socketIds) {
          socketIds.delete(socket.id);
          if (socketIds.size === 0) {
            this.orgMemberSocketIds.delete(socket.orgMemberId);
            await redisService.unsubscribeFromOrgMemberEvents(socket.orgMemberId);
            this.orgMemberEventSubscriptions.delete(socket.orgMemberId);
            logger.info(`🔌 [DISCONNECT] Unsubscribed org-member ${socket.orgMemberId} — no local sockets remain on this pod`);
          }
        }
      }

      // Check if user has other active connections
      const remainingConnections = await redisService.getUserConnections(userId);
      
      let activeConnections = 0;
      
      if (this.io && remainingConnections.length > 0) {
        // Verify each remaining connection is actually active across the cluster
        for (const sockId of remainingConnections) {
          try {
            const sockets = await this.io.in(sockId).fetchSockets();
            if (sockets && sockets.length > 0) {
              activeConnections++;
            } else {
              // It's a ghost connection, clean it up!
              logger.info(`🧹 [DISCONNECT-DEBUG] Removing ghost connection ${sockId} for user ${userId}`);
              await redisService.removeUserConnection(userId, sockId);
            }
          } catch (error) {
            logger.error(`Error verifying connection ${sockId} for user ${userId}:`, error);
          }
        }
      }
      
      if (activeConnections > 0) {
        // User has other tabs/devices open - do nothing, they're still connected
        logger.info(`👤 [USER-STATUS] User ${userName || userEmail} still has ${activeConnections} active connection(s), staying ONLINE`);
      } else {
        // No remaining active connections - schedule offline with grace period
        // This allows the user to reconnect (e.g., page refresh) without flickering offline
        logger.info(`👤 [DISCONNECT-DEBUG] Scheduling offline job for user ${userName || userEmail} (${userId}) with grace period`);
        const scope = this.socketScope(socket);
        if (scope) {
          await scheduleOfflineJobForSocketUser(scope);
        } else {
          logger.warn(`👤 [DISCONNECT-DEBUG] Socket ${socket.id} has no workspace; not scheduling the offline job for ${userId}`);
        }
      }

      // Clean up typing indicators for this user
      await typingService.cleanupUserTyping(userId);

      // Get all sessions this socket was subscribed to and clean up
      const rooms = Array.from(socket.rooms);
      for (const room of rooms) {
        if (room.startsWith('session:')) {
          const sessionId = room.replace('session:', '');
          await redisService.unsubscribeFromSession(sessionId, socket.id);

          // Broadcast updated typing state (user is no longer typing)
          const isChannel = await this.isChannelSession(socket, sessionId);
          const typingUsers = isChannel
            ? await typingService.getTypingUsersInChannel(sessionId)
            : await typingService.getTypingUsersInConversation(sessionId);

          this.gate.sendToRoom(room, this.sessionWorkspaces.get(sessionId), 'typing_updated', {
            sessionId,
            typingUsers,
            isChannel,
            timestamp: new Date()
          }, { exceptSocketId: socket.id });
        }
      }

      logger.info(`User ${userEmail} disconnected from WebSocket`);
    } catch (error) {
      logger.error('Error handling disconnection:', error);
    }
  }

  private async handleSosAlertAcknowledgment(socket: AuthenticatedSocket, data: { alertId: string }): Promise<void> {
    try {
      const { userId } = socket;
      if (!userId) return;
      const alertId = data?.alertId;
      if (!alertId || typeof alertId !== 'string') {
        logger.warn(`[SOS-ACK] Invalid alertId received from user ${userId}`);
        return;
      }
      // Verify the acking user owns this alert (by userId or same orgMember)
      const notification = await repositories.notifications.findById(alertId);
      if (!notification) {
        logger.warn(`[SOS-ACK] Alert ${alertId} not found, ignoring ack from user ${userId}`);
        return;
      }
      let isOwner = notification.userId === userId;
      if (!isOwner && socket.orgMemberId) {
        const owner = await repositories.users.findById(notification.userId);
        isOwner = !!owner?.orgMemberId && owner.orgMemberId === socket.orgMemberId;
      }
      if (!isOwner) {
        logger.warn(`[SOS-ACK] User ${userId} does not own alert ${alertId}, ignoring ack`);
        return;
      }

      await repositories.notifications.dismiss(alertId, notification.userId);

      // Forward ack to the user's other sessions across all workspaces
      const connections = socket.orgMemberId
        ? await redisService.getOrgMemberConnections(socket.orgMemberId)
        : await redisService.getUserConnections(userId);
      const others = connections.filter(id => id !== socket.id);
      logger.info(`[SOS-ACK] User ${userId} acknowledged alert ${alertId}, forwarding to ${others.length} other connection(s)`);
      const sessionLogins = await this.workspaceSessionLogins(others, notification.workspaceId);
      for (const socketId of others) {
        this.gate.sendToSocketId(socketId, notification.workspaceId, 'sos_alert_acknowledged', { alertId }, sessionLogins);
      }
    } catch (error) {
      logger.error(`[SOS-ACK] Error handling SOS acknowledgment for alert ${data?.alertId}`, error);
    }
  }

  /** Tells the client which of its stored SOS alerts were already dismissed elsewhere. */
  private async handleSosAlertsSync(socket: AuthenticatedSocket, data: { alertIds: string[] }): Promise<void> {
    try {
      const { userId } = socket;
      if (!userId) return;
      const alertIds = Array.isArray(data?.alertIds)
        ? data.alertIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 50)
        : [];
      if (alertIds.length === 0) return;

      // Match against all of the user's workspace identities
      let userIds: string[] = [userId];
      if (socket.orgMemberId) {
        const siblings = await repositories.users.findMany({
          where: { orgMemberId: socket.orgMemberId },
        });
        if (siblings.length > 0) userIds = siblings.map(u => u.id);
      }

      const dismissed = await repositories.notifications.findMany({
        where: { id: { in: alertIds }, userId: { in: userIds }, status: 'DISMISSED' },
        select: { id: true, workspaceId: true },
      });
      if (dismissed.length === 0) return;

      logger.info(`[SOS-SYNC] User ${userId}: ${dismissed.length}/${alertIds.length} stored alert(s) already dismissed elsewhere`);
      for (const { id, workspaceId } of dismissed) {
        const sessionLogins = await this.workspaceSessionLogins([socket.id], workspaceId);
        this.gate.sendToSocket(socket, workspaceId, 'sos_alert_acknowledged', { alertId: id }, sessionLogins);
      }
    } catch (error) {
      logger.error('[SOS-SYNC] Error reconciling SOS alerts:', error);
    }
  }

  private async handleNotificationAcknowledgment(socket: AuthenticatedSocket, data: { notificationId: string }): Promise<void> {
    try {
      const { userId } = socket;
      const { notificationId } = data;

      logger.info(`🔔 [NOTIFICATION-ACK] User ${userId} acknowledged notification ${notificationId}`);

      // Call notification service to mark as acknowledged
      const success = await notificationService.acknowledgeNotification(notificationId, userId);

      if (success) {
        logger.info(`✅ [NOTIFICATION-ACK] Successfully processed acknowledgment for notification ${notificationId} from user ${userId}`);
      } else {
        logger.warn(`⚠️ [NOTIFICATION-ACK] Failed to process acknowledgment for notification ${notificationId} from user ${userId}`);
      }
    } catch (error) {
      logger.error(`❌ [NOTIFICATION-ACK] Error processing notification acknowledgment:`, error);
    }
  }

  private async handleBulkSubscription(socket: AuthenticatedSocket, data: SubscribeToChannelsData): Promise<void> {
    try {
      const { userId } = socket;
      const channels = Array.isArray(data?.channels) ? data.channels : [];
      const conversations = Array.isArray(data?.conversations) ? data.conversations : [];
      // Observe-only: no cap enforced (see needs-design). Log large requests so
      // real subscription counts inform the eventual bound.
      const BULK_SUB_OBSERVE_THRESHOLD = 500;
      const requestedCount = channels.length + conversations.length;
      if (requestedCount > BULK_SUB_OBSERVE_THRESHOLD) {
        logger.warn(`[BULK-SUB-OBSERVE] Socket ${socket.id} (user ${userId}) requested ${requestedCount} subscriptions (no cap enforced)`);
      }

      // 🔒 Authorize every requested session against the user's channel membership /
      // workspace BEFORE subscribing. Mirrors the HTTP ACL in conversationController.
      const authorizedSessions: string[] = [];

      for (const channelId of channels) {
        if (await this.canAccessChannel(socket, channelId)) {
          authorizedSessions.push(channelId);
        } else {
          logger.warn(`🚫 [BULK-SUB] User ${userId} not authorized for channel ${channelId}; skipping`);
        }
      }

      for (const conversationId of conversations) {
        if (await this.canAccessConversation(socket, conversationId)) {
          authorizedSessions.push(conversationId);
        } else {
          logger.warn(`🚫 [BULK-SUB] User ${userId} not authorized for conversation ${conversationId}; skipping`);
        }
      }

      // Reset this socket's subscriptions, then subscribe only to authorized sessions.
      await this.clearSocketSubscriptions(socket.id);
      for (const sessionId of authorizedSessions) {
        // canAccessChannel/canAccessConversation only pass a session of the socket's own workspace.
        this.sessionWorkspaces.set(sessionId, socket.workspaceId!);
        await this.addSocketSubscription(socket.id, sessionId);
      }

      // Confirm subscription (only the sessions the user is actually allowed on).
      this.gate.sendToSocket(socket, socket.workspaceId, 'subscriptions_updated', {
        subscribed: authorizedSessions,
        total: authorizedSessions.length,
        timestamp: new Date()
      });
    } catch (error) {
      logger.error(`❌ [BULK-SUB] Error in bulk subscription for socket ${socket.id}:`, error);
      this.gate.sendError(socket, 'subscription_error', 'Failed to subscribe to channels');
    }
  }

  /**
   * Authorization for subscribing to a channel's real-time stream.
   * Mirrors the HTTP ACL (conversationController): allow if the user is a channel
   * participant, or the channel is not PRIVATE — always scoped to the user's workspace.
   * DMs and group DMs are created PRIVATE, so they require participation.
   */
  private async canAccessChannel(socket: AuthenticatedSocket, channelId: string): Promise<boolean> {
    if (!channelId || typeof channelId !== 'string') return false;
    try {
      // Tenant boundary (fail-closed): a socket with no resolved workspace is denied,
      // and a channel whose workspaceId is set must match it.
      const scope = this.socketScope(socket);
      if (!scope) return false;
      const channel = await findChannelForSocketData(scope, channelId);
      if (!channel) return false;
      if (channel.workspaceId && channel.workspaceId !== socket.workspaceId) {
        return false;
      }

      if (channel.visibility === 'PRIVATE') {
        return await isChannelParticipantForSocketData(scope, channelId);
      }
      return true;
    } catch (error) {
      logger.error(`❌ [BULK-SUB] canAccessChannel failed for ${channelId}:`, error);
      return false;
    }
  }

  /**
   * Authorization for subscribing to a conversation (thread). Access derives from
   * the parent channel's ACL, scoped to the user's workspace.
   */
  private async canAccessConversation(socket: AuthenticatedSocket, conversationId: string): Promise<boolean> {
    if (!conversationId || typeof conversationId !== 'string') return false;
    try {
      // Tenant boundary (fail-closed) — see canAccessChannel.
      const scope = this.socketScope(socket);
      if (!scope) return false;
      const conversation = await findConversationForSocketData(scope, conversationId);
      if (!conversation) return false;
      if (conversation.workspaceId && conversation.workspaceId !== socket.workspaceId) {
        return false;
      }

      return await this.canAccessChannel(socket, conversation.channelId);
    } catch (error) {
      logger.error(`❌ [BULK-SUB] canAccessConversation failed for ${conversationId}:`, error);
      return false;
    }
  }

  private async handleAgentProgressSync(socket: AuthenticatedSocket, data: AgentProgressSyncData): Promise<void> {
    try {
      const requested = Array.isArray(data?.conversationIds) ? data.conversationIds : [];
      const unique = [...new Set(requested.filter((id): id is string => typeof id === 'string' && id.length > 0))]
        .slice(0, AGENT_PROGRESS_SYNC_MAX_IDS);

      // 🔒 Same ACL as the HTTP GET and subscribe_to_channels.
      const authorized = (
        await Promise.all(unique.map(async (id) => ((await this.canAccessConversation(socket, id)) ? id : null)))
      ).filter((id): id is string => id !== null);

      const remembered = this.agentProgressSyncIds.get(socket.id) ?? new Set<string>();
      for (const id of authorized) {
        remembered.delete(id); // re-insert so the most recent asks survive trimming
        remembered.add(id);
      }
      while (remembered.size > AGENT_PROGRESS_REMEMBERED_MAX_IDS) {
        const oldest = remembered.values().next().value;
        if (oldest === undefined) break;
        remembered.delete(oldest);
      }
      this.agentProgressSyncIds.set(socket.id, remembered);

      await this.emitAgentProgressSnapshot(socket, authorized);
    } catch (error) {
      logger.error(`❌ [AGENT-PROGRESS] sync failed for socket ${socket.id}:`, error);
    }
  }

  /** Emit the current agent-progress state for each conversation — empty arrays included, so a missed `done` clears. */
  private async emitAgentProgressSnapshot(socket: AuthenticatedSocket, conversationIds: string[]): Promise<void> {
    if (conversationIds.length === 0) return;
    const entries: Record<string, AgentProgressEntry[]> = {};
    await Promise.all(
      conversationIds.map(async (id) => {
        entries[id] = await readAgentProgress(socket.workspaceId!, id);
      }),
    );
    // The ids were authorized by canAccessConversation, which only passes the socket's own workspace.
    this.gate.sendToSocket(socket, socket.workspaceId, 'agent_progress_snapshot', { entries });
  }

  /** Replay snapshots to every socket on this pod — used after the Redis subscriber reconnects. */
  private resyncAgentProgress(): void {
    setTimeout(() => {
      for (const [socketId, ids] of this.agentProgressSyncIds) {
        const socket = this.io?.sockets.sockets.get(socketId) as AuthenticatedSocket | undefined;
        if (!socket) {
          this.agentProgressSyncIds.delete(socketId);
          continue;
        }
        void this.emitAgentProgressSnapshot(socket, [...ids]).catch((error) =>
          logger.error(`❌ [AGENT-PROGRESS] resync failed for socket ${socketId}:`, error),
        );
      }
    }, AGENT_PROGRESS_RESYNC_DELAY_MS);
  }

  // private async handleAddSubscription(socket: AuthenticatedSocket, data: ChannelSubscriptionData): Promise<void> {
  //   try {
  //     const { sessionId } = data;

  //     logger.info(`➕ [ADD-SUB] Socket ${socket.id} adding subscription to session: ${sessionId}`);

  //     await this.addSocketSubscription(socket.id, sessionId);

  //     socket.emit('subscription_added', {
  //       sessionId,
  //       timestamp: new Date()
  //     });

  //     logger.info(`✅ [ADD-SUB] Socket ${socket.id} subscribed to session: ${sessionId}`);
  //   } catch (error) {
  //     logger.error(`❌ [ADD-SUB] Error adding subscription for socket ${socket.id}:`, error);
  //     socket.emit('subscription_error', { message: 'Failed to add channel subscription' });
  //   }
  // }

  // private async handleRemoveSubscription(socket: AuthenticatedSocket, data: ChannelSubscriptionData): Promise<void> {
  //   try {
  //     const { sessionId } = data;

  //     logger.info(`➖ [REMOVE-SUB] Socket ${socket.id} removing subscription from session: ${sessionId}`);

  //     await this.removeSocketSubscription(socket.id, sessionId);

  //     socket.emit('subscription_removed', {
  //       sessionId,
  //       timestamp: new Date()
  //     });

  //     logger.info(`✅ [REMOVE-SUB] Socket ${socket.id} unsubscribed from session: ${sessionId}`);
  //   } catch (error) {
  //     logger.error(`❌ [REMOVE-SUB] Error removing subscription for socket ${socket.id}:`, error);
  //     socket.emit('subscription_error', { message: 'Failed to remove channel subscription' });
  //   }
  // }

  /**
   * Setup global presence subscription
   * Subscribes to Redis Pub/Sub for presence events and broadcasts to all connected clients
   * This enables multi-server support - status changes on one server are broadcast to all servers
   */
  private async setupPresenceSubscription(): Promise<void> {
    try {
      logger.info('👤 [PRESENCE] Setting up global presence subscription...');
      
      await redisService.subscribeToPresenceEvents(async (event: PresenceEvent) => {
        await this.handlePresenceEvent(event);
      });
      
      logger.info('[PRESENCE] Global presence subscription active');
    } catch (error) {
      logger.error('[PRESENCE] Error setting up presence subscription:', error);
    }
  }

  /** The auth sessions of these sockets that have entered `workspaceId`, for the gate. */
  private async workspaceSessionLogins(socketIds: string[], workspaceId: string): Promise<WorkspaceSessionLogins> {
    const sessionIds = socketIds.flatMap((socketId) => {
      const socket = this.io?.sockets.sockets.get(socketId) as AuthenticatedSocket | undefined;
      return socket?.authSessionId ? [socket.authSessionId] : [];
    });
    return new Set((await authSessionService.workspaceLogins(sessionIds, workspaceId)).keys());
  }

  /** The workspace a user row belongs to; null when the user is gone. */
  private async userWorkspaceId(userId: string): Promise<string | null> {
    const cached = this.userWorkspaces.get(userId);
    if (cached) return cached;
    const user = await repositories.users.findByIdWithWorkspace(userId);
    if (!user?.workspaceId) return null;
    // Only a lookup cache: start over rather than grow without bound on a long-lived pod.
    if (this.userWorkspaces.size >= 50_000) this.userWorkspaces.clear();
    this.userWorkspaces.set(userId, user.workspaceId);
    return user.workspaceId;
  }

  /** Every socket with an auth session joins that session's room, so a logout can close it. */
  private authSessionRoom(authSessionId: string): string {
    return `auth-session:${authSessionId}`;
  }

  /** Close this pod's sockets of these revoked auth sessions; the client reconnects and is refused. */
  private disconnectRevokedSessions(sessionIds: string[]): void {
    if (!this.io) return;
    for (const sessionId of sessionIds) {
      const room = this.authSessionRoom(sessionId);
      const count = this.io.sockets.adapter.rooms.get(room)?.size ?? 0;
      if (count === 0) continue;
      logger.info(`[AUTH-REVOKED] Auth session ${sessionId} was revoked; disconnecting ${count} socket(s)`);
      this.io.in(room).disconnectSockets(true);
    }
  }

  /** Every socket joins its own workspace's room, so presence only reaches that workspace. */
  private presenceRoom(workspaceId: string): string {
    return `presence:${workspaceId}`;
  }

  /**
   * Handle presence events from Redis Pub/Sub
   * Broadcasts status updates to the clients of the user's workspace on this server
   */
  private async handlePresenceEvent(event: PresenceEvent): Promise<void> {
    try {
      if (!this.io) {
        logger.info(`[PRESENCE-DEBUG] No io instance, skipping presence event`);
        return;
      }

      const { userId, workspaceId, status } = event;

      logger.info(`[PRESENCE] Received presence event: user=${userId}, status=${status}`);
      logger.info(`[PRESENCE-DEBUG] Full event: ${JSON.stringify(event)}`);

      // An event without a workspace (e.g. from a pod still on the old code) goes nowhere.
      if (!workspaceId) {
        logger.warn(`[PRESENCE] Dropping presence event for user ${userId}: no workspaceId`);
        return;
      }

      const broadcastPayload = {
        userId,
        status,
        onlineUsers: [], // Fallback for backwards compatibility with old frontend clients
      };

      this.gate.sendToRoom(this.presenceRoom(workspaceId), workspaceId, 'user_status_updated', broadcastPayload);

      logger.debug(`[PRESENCE] Broadcast complete for user_status_updated`);
    } catch (error) {
      logger.error('[PRESENCE] Error handling presence event:', error);
    }
  }

  // Setup user event subscription (once per user)
  private async setupUserEventSubscription(userId: string): Promise<void> {
    // Check if we're already subscribed to this user's events
    if (this.userEventSubscriptions.has(userId)) {
      logger.info(`👤 [USER-EVENTS] Already subscribed to events for user: ${userId}`);
      return;
    }

    try {
      logger.info(`👤 [USER-EVENTS] Setting up event subscription for user: ${userId}`);

      await redisService.subscribeToUserEvents(userId, (event: any) => {
        this.handleUserEvent(userId, event);
      });

      this.userEventSubscriptions.set(userId, true);
      logger.info(`✅ [USER-EVENTS] Successfully subscribed to events for user: ${userId}`);
    } catch (error) {
      logger.error(`❌ [USER-EVENTS] Error setting up user event subscription for ${userId}:`, error);
    }
  }

  private async setupOrgMemberEventSubscription(orgMemberId: string): Promise<void> {
    if (this.orgMemberEventSubscriptions.has(orgMemberId)) return;

    try {
      await redisService.subscribeToOrgMemberEvents(orgMemberId, (event: OrgMemberEvent) => {
        this.handleOrgMemberEvent(orgMemberId, event);
      });
      this.orgMemberEventSubscriptions.set(orgMemberId, true);
      logger.info(`✅ [ORGMEMBER-EVENTS] Subscribed to events for orgMember: ${orgMemberId}`);
    } catch (error) {
      logger.error(`❌ [ORGMEMBER-EVENTS] Failed subscribing orgMember ${orgMemberId}:`, error);
    }
  }

  private async handleOrgMemberEvent(orgMemberId: string, event: OrgMemberEvent): Promise<void> {
    try {
      if (event.type !== 'notification_received') return;

      const sourceUserId = event.data.sourceUserId;

      const socketIds = await redisService.getOrgMemberConnections(orgMemberId);
      if (socketIds.length === 0) return;

      // Only this pod's sockets; the other pods got the same event and serve theirs.
      const sockets = socketIds
        .map(socketId => this.io?.sockets.sockets.get(socketId) as AuthenticatedSocket | undefined)
        // Enforce strict orgMemberId match — guards against cross-tenant leakage.
        .filter((socket): socket is AuthenticatedSocket => !!socket && socket.orgMemberId === orgMemberId);
      if (sockets.length === 0) return;

      const workspaceId = await this.notificationWorkspaceId(event, sourceUserId);
      if (!workspaceId) {
        logger.warn(`[ORGMEMBER-EVENT] No workspace for notification of user ${sourceUserId}; dropping`);
        return;
      }

      // A device gets a workspace's notifications only once its auth session has entered that
      // workspace (auth_session_workspace_access): logged in to w1 and never switched to w2, no
      // w2 notification. Read per event, so a switch in any tab of the session counts at once.
      const logins = await authSessionService.workspaceLogins(
        sockets.flatMap(socket => (socket.authSessionId ? [socket.authSessionId] : [])),
        workspaceId,
      );

      const sessionLogins: WorkspaceSessionLogins = new Set(logins.keys());

      for (const socket of sockets) {
        // A socket with no auth session (SDK device-flow) only gets the workspace of its token.
        if (!this.gate.isAuthenticatedIn(socket, workspaceId, sessionLogins)) continue;

        const workspaceLoginId = socket.authSessionId ? logins.get(socket.authSessionId) : undefined;
        await this.handleNotificationEvent(sourceUserId, orgMemberId, socket.id, event, workspaceId, workspaceLoginId, sessionLogins);
      }
    } catch (error) {
      logger.error(`[ORGMEMBER-EVENT] Error handling event for orgMember ${orgMemberId}:`, error);
    }
  }

  /**
   * The workspace a notification belongs to: the producer's `workspaceId`, else the
   * recipient's own workspace user (its row carries the workspace). Null when neither is known.
   */
  private async notificationWorkspaceId(event: OrgMemberEvent, sourceUserId: string): Promise<string | null> {
    const published = event.data.workspaceId;
    if (published) return published;
    const user = await repositories.users.findByIdWithWorkspace(sourceUserId);
    return user?.workspaceId ?? null;
  }

  // Handle user events from Redis and broadcast to user's connections
  private async handleUserEvent(userId: string, event: any): Promise<void> {
    try {
      logger.info(`👤 [USER-EVENT] Received event for user ${userId}:`, {
        type: event.type,
        timestamp: event.timestamp
      });

      if (event.type === 'notification_received') {
        logger.info(`👤 [USER-EVENT] Ignoring legacy user-channel notification for user ${userId}; notifications route by orgMemberId`);
        return;
      }

      const roomName = `user:${userId}`;
      const payload = { ...event.data, timestamp: event.timestamp };
      const workspaceId = await this.userWorkspaceId(userId);

      // Storage ciphertext (an ephemeral message's content from a transit-proxied app, stored
      // under the workspace DEK and never decrypted on the server) is re-encrypted per socket
      // for that tab's transit key, as broadcastToSession does; a socket without one gets nothing.
      if (this.io && this.requiresRecipientTransform(payload)) {
        const socketIds = Array.from(this.io.sockets.adapter.rooms.get(roomName) ?? []);
        await this.emitPerRecipient(socketIds, workspaceId, event.type, payload, (recipientPayload) => recipientPayload, pushedRecord(payload));
        logger.info(`✅ [USER-EVENT] Broadcasted ${event.type} per recipient to room ${roomName}`);
        return;
      }

      this.gate.sendToRoom(roomName, workspaceId, event.type, payload);

      logger.info(`✅ [USER-EVENT] Broadcasted ${event.type} to room user:${userId}`);
    } catch (error) {
      logger.error(`❌ [USER-EVENT] Error handling user event for ${userId}:`, error, event);
    }
  }

  /**
   * Helper to handle notification events with edge creation and platform filtering
   * Returns true if the event was fully handled (emitted or skipped), false if it should fall back to standard emission
   */
  private async handleNotificationEvent(
    userId: string,
    orgMemberId: string,
    socketId: string,
    event: OrgMemberEvent,
    workspaceId: string,
    /** The socket's login in the notification's workspace: the preview is encrypted for its client. */
    workspaceLoginId: string | undefined,
    sessionLogins: WorkspaceSessionLogins,
  ): Promise<boolean> {
    try {
      const platform = await redisService.getOrgMemberSocketPlatform(orgMemberId, socketId);
      
      // Skip if platform is mobile (iOS/Android) as they get Push Notifications
      if (platform === 'mobile' || platform === 'ios' || platform === 'android') {
          return true; // Handled by skipping
      }

      // For Web/Electron, create a specific notification entry at the edge
      
      const preview = await notificationPreviewForSocket({ userId, workspaceId }, { kind: 'notification', id: event.data.id }, event.data.preview, workspaceLoginId, { channel: 'socket', notificationId: event.data.id });
      const notification = { ...event.data, preview };
      const notificationData: NotificationData = {
        title: notification.title,
        message: notification.message,
        type: notification.type as NotificationType, // Cast to enum value
        actionUrl: notification.actionUrl ?? undefined,
        relatedEntityType: notification.data?.relatedEntityType as string | undefined,
        relatedEntityId: notification.data?.relatedEntityId as string | undefined,
        workspaceId,
      };

      const { notificationService: persistenceService } = await import('./notificationService');
      const notificationEntry = await persistenceService.createSessionNotification(
        userId,
        notificationData,
        NotificationDeliveryMethod.BROWSER
      );
      
      // Emit with the new specific ID
      this.gate.sendToSocketId(
        socketId,
        workspaceId,
        notificationReceivedSocketEvent.name,
        eventForWire(notificationReceivedSocketEvent, {
          notification: { ...notification, id: notificationEntry.id },
          timestamp: event.timestamp,
        }),
        sessionLogins,
      );
      
      return true; // Successfully emitted
    } catch (err) {
      logger.error(`❌ [USER-EVENT] Failed to create edge notification for user ${userId} socket ${socketId}:`, err);
      return false; // Fallback to standard emission
    }
  }

  // Socket subscription management methods
  private async addSocketSubscription(socketId: string, sessionId: string): Promise<void> {
    // Check if this socket is already subscribed to this session (prevent duplicates)
    const existingSocketSessions = this.socketSubscriptions.get(socketId);
    if (existingSocketSessions && existingSocketSessions.has(sessionId)) {
      logger.info(`🔴 [SUB-DEDUPE] Socket ${socketId} already subscribed to session ${sessionId}, skipping`);
      return;
    }

    // Add to socket -> sessions mapping
    if (!this.socketSubscriptions.has(socketId)) {
      this.socketSubscriptions.set(socketId, new Set());
    }
    this.socketSubscriptions.get(socketId)!.add(sessionId);

    // Add to session -> sockets mapping
    if (!this.sessionSubscribers.has(sessionId)) {
      this.sessionSubscribers.set(sessionId, new Set());
    }
    const subscribersForSession = this.sessionSubscribers.get(sessionId)!;
    const wasEmpty = subscribersForSession.size === 0;
    subscribersForSession.add(socketId);

    // Subscribe to Redis for this session if this is the first socket for this session
    if (wasEmpty) {
      // logger.info(`🔴 [REDIS-SUB] First subscriber for session ${sessionId}, subscribing to Redis`);
      await redisService.subscribeToSessionMessages(sessionId, (message) => {
        this.handleRedisMessage(sessionId, message);
      });
    } else {
      // logger.info(`🔴 [REDIS-SUB] Session ${sessionId} already has ${subscribersForSession.size} subscribers`);
    }
  }

  private async removeSocketSubscription(socketId: string, sessionId: string): Promise<void> {
    // Remove from socket -> sessions mapping
    const socketSessions = this.socketSubscriptions.get(socketId);
    if (socketSessions) {
      socketSessions.delete(sessionId);
      if (socketSessions.size === 0) {
        this.socketSubscriptions.delete(socketId);
      }
    }

    // Remove from session -> sockets mapping
    const sessionSockets = this.sessionSubscribers.get(sessionId);
    if (sessionSockets) {
      sessionSockets.delete(socketId);

      // If no more sockets for this session, unsubscribe from Redis
      if (sessionSockets.size === 0) {
        // logger.info(`🔴 [REDIS-UNSUB] No more subscribers for session ${sessionId}, unsubscribing from Redis`);
        this.sessionSubscribers.delete(sessionId);
        this.sessionWorkspaces.delete(sessionId);
        await redisService.unsubscribeFromSessionMessages(sessionId);
      }
    }
  }

  private async clearSocketSubscriptions(socketId: string): Promise<void> {
    const socketSessions = this.socketSubscriptions.get(socketId);
    if (socketSessions) {
      // Remove this socket from all sessions it was subscribed to
      for (const sessionId of socketSessions) {
        await this.removeSocketSubscription(socketId, sessionId);
      }
    }
  }

  private handleRedisMessage = (sessionId: string, message: ChatMessage): void => {
    try {
      logger.info(`📨 [REDIS-MSG] Received message for session ${sessionId}:`, {
        messageId: message.messageId,
        senderId: message.senderId
      });

      // Find all sockets subscribed to this session
      const subscribedSockets = this.sessionSubscribers.get(sessionId);
      if (subscribedSockets && subscribedSockets.size > 0) {
        logger.info(`📤 [REDIS-RELAY] Relaying to ${subscribedSockets.size} sockets:`, Array.from(subscribedSockets));

        const workspaceId = this.sessionWorkspaces.get(sessionId);
        if (this.requiresRecipientTransform(message)) {
          void this.emitPerRecipient(Array.from(subscribedSockets), workspaceId, 'session_activity', message, (recipientMessage) => ({
            sessionId,
            message: recipientMessage,
            type: 'new_message',
            timestamp: new Date()
          }), pushedRecord(message));
          return;
        }

        // Send to each subscribed socket
        for (const socketId of subscribedSockets) {
          this.gate.sendToSocketId(socketId, workspaceId, 'session_activity', {
            sessionId,
            message,
            type: 'new_message',
            timestamp: new Date()
          });
        }
      } else {
        logger.info(`📭 [REDIS-RELAY] No subscribers for session ${sessionId}`);
      }
    } catch (error) {
      logger.error(`❌ [REDIS-MSG] Error handling Redis message for session ${sessionId}:`, error);
    }
  };

  // Utility methods for broadcasting from other parts of the application
  async broadcastToSession(sessionId: string, event: string, data: any): Promise<void> {

    if (!this.io) {
      logger.info('❌ [WEBSOCKET-SERVICE] WebSocket server not initialized');
      logger.warn('WebSocket server not initialized');
      return;
    }

    const roomName = `session:${sessionId}`;
    const workspaceId = this.sessionWorkspaces.get(sessionId);

    if (this.requiresRecipientTransform(data)) {
      // Room membership is this pod's in-memory adapter, the same sockets io.to(room) reaches.
      const socketIds = Array.from(this.io.sockets.adapter.rooms.get(roomName) ?? []);
      await this.emitPerRecipient(socketIds, workspaceId, event, data, (recipientData) => recipientData, pushedRecord(data));
      return;
    }

    this.gate.sendToRoom(roomName, workspaceId, event, data);
  }

  /**
   * A payload carrying storage ciphertext (`ENC:v1|<dekId>|…`, left in place by DEK
   * passthrough) must be re-encrypted per recipient before it reaches a socket: each
   * client only holds its own transit keys. Payloads without it (every broadcast except
   * passthrough routes) skip this and never call the encryption service.
   */
  private requiresRecipientTransform(data: unknown): boolean {
    return (
      config.enc.enableDbEncryption &&
      containsServerCiphertext(data)
    );
  }

  /**
   * Storage ciphertext to transit ciphertext per recipient socket, for the transit key its
   * workspace login registered (the socket's auth session in the socket's workspace, read once per
   * event as for notifications). One encryption-service call per recipient, run concurrently, so a
   * busy room costs N calls per message. A socket with no login, or whose transform fails, gets
   * nothing: sending the payload as-is would leak storage ciphertext it cannot (and must not) decrypt.
   * `parent` is the record pushed, which each call names; a payload that names none is sent to nobody.
   */
  private async emitPerRecipient<T>(
    socketIds: string[],
    workspaceId: string | null | undefined,
    event: string,
    data: T,
    wrap: (recipientData: T) => unknown,
    parent: Parent | undefined,
  ): Promise<void> {
    if (!parent) {
      logger.warn(`[WS-ENC] ${event} names no record; not sending it with storage ciphertext`);
      return;
    }
    const sockets = socketIds.flatMap((socketId) => {
      const socket = this.io?.sockets.sockets.get(socketId) as TransitKeyedSocket | undefined;
      // Not connected to this pod any more; a plain emit would be a no-op too.
      if (!socket) return [];
      // Checked before transforming, so no other workspace's data is even re-encrypted for it.
      if (!this.gate.isAuthenticatedIn(socket, workspaceId)) {
        logger.warn(`[WS-GATE] Not sending ${event} to socket ${socketId}: not authenticated in workspace ${workspaceId ?? '(none)'}`);
        return [];
      }
      return [{ socketId, socket }];
    });
    const logins = await this.socketWorkspaceLogins(sockets.map(({ socket }) => socket));
    await Promise.all(
      sockets.map(async ({ socketId, socket }) => {
        try {
          if (!socket.workspaceId) {
            logger.warn(`[WS-ENC] Socket ${socketId} has no workspace; not sending ${event} with storage ciphertext`);
            return;
          }
          const workspaceAccessId = socket.authSessionId ? logins.get(`${socket.workspaceId}:${socket.authSessionId}`) : undefined;
          if (!workspaceAccessId) {
            logger.warn(`[WS-ENC] Socket ${socketId} has no workspace login; not sending ${event} with storage ciphertext`);
            return;
          }
          const caller: TransitCaller = { recipient: { workspaceAccessId } };
          const { body } = await transformPushForSocket({ userId: socket.userId ?? socketId, workspaceId: socket.workspaceId }, parent, data, caller);
          this.gate.sendToSocket(socket, workspaceId, event, wrap(body));
        } catch (error) {
          logger.warn(`[WS-ENC] DEK to transit transform failed for socket ${socketId}; not sending ${event}`, {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );
  }

  /**
   * The live workspace login of each socket's auth session in the socket's workspace, keyed
   * `<workspaceId>:<authSessionId>`: one lookup per workspace. A lookup that fails leaves its sockets out.
   */
  private async socketWorkspaceLogins(sockets: TransitKeyedSocket[]): Promise<Map<string, string>> {
    const sessionsByWorkspace = new Map<string, string[]>();
    for (const socket of sockets) {
      if (!socket.workspaceId || !socket.authSessionId) continue;
      const sessions = sessionsByWorkspace.get(socket.workspaceId) ?? [];
      sessions.push(socket.authSessionId);
      sessionsByWorkspace.set(socket.workspaceId, sessions);
    }
    const logins = new Map<string, string>();
    await Promise.all(
      [...sessionsByWorkspace].map(async ([workspaceId, sessionIds]) => {
        try {
          for (const [sessionId, loginId] of await authSessionService.workspaceLogins(sessionIds, workspaceId)) {
            logins.set(`${workspaceId}:${sessionId}`, loginId);
          }
        } catch (error) {
          logger.warn(`[WS-ENC] Workspace logins lookup failed for workspace ${workspaceId}`, {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );
    return logins;
  }

  /**
   * Payload shape is the shared wire type, not a local copy. The previous inline
   * duplicate had drifted from what producers actually send — it was missing channelId
   * and isStageOverdue, both of which the client filters on — so a producer omitting
   * them type-checked fine and silently mis-counted.
   */
  broadcastTicketCountsUpdate(payload: Omit<TicketCountsEvent, 'timestamp'>): void {
    // Published, not emitted. `ticket-counts:*` room membership lives in each pod's
    // in-memory Socket.IO adapter, so emitting here would only reach sockets on the pod
    // that happened to serve the mutation — the board open on any other pod would never
    // hear about it. The event goes out on Redis and comes back to EVERY pod, this one
    // included, through setupTicketCountsSubscription below, which does the local emit.
    //
    // Deliberately no `this.io` guard: a process with no websocket server still has a
    // Redis publisher, so worker-driven ticket changes (automations, ETA deadlines) now
    // reach users instead of being dropped at the guard.
    const event: TicketCountsEvent = {
      ...payload,
      timestamp: new Date().toISOString(),
    };

    // Routing is validated HERE rather than on the delivery side so a broken event is
    // reported once, by the pod holding the mutation context, instead of once per pod.
    const rooms = this.collectTicketCountsRooms(event);

    if (rooms.length === 0) {
      logger.warn(
        `[TICKET-COUNTS] Ticket ${event.ticket.id} (${event.operation}) has no boardId, projectId, assignedTo, createdBy or userGroupId — no room can be derived, so no client can ever receive this. Skipping publish.`,
      );
      return;
    }

    // A room the subscribe handler would reject can never have members, so emitting to it
    // is a silent no-op. Most likely cause: an identity value stored `user:`-prefixed,
    // which yields `ticket-counts:user:user:<id>`.
    const malformed = rooms.filter(room => !WebSocketService.TICKET_COUNTS_ROOM_PATTERN.test(room));
    if (malformed.length > 0) {
      logger.warn(
        `[TICKET-COUNTS] Ticket ${event.ticket.id} produced room name(s) no client can subscribe to: ${malformed.join(', ')}. These will reach nobody.`,
      );
    }

    logger.info(
      `[TICKET-COUNTS] Publishing ${event.operation} for ticket ${event.ticket.id} to ${rooms.length} room(s): ${rooms.join(', ')}`,
    );

    void redisService.broadcastTicketCountsEvent(event);
  }

  /**
   * Rooms an event must reach, from the ticket and (for moves) its previous state.
   * Pure function of the payload, so the publishing pod and every receiving pod agree.
   */
  private collectTicketCountsRooms(event: TicketCountsEvent): string[] {
    const rooms = new Set<string>();
    for (const room of this.getTicketCountsRooms(event.ticket)) {
      rooms.add(room);
    }
    if (event.previousTicket) {
      for (const room of this.getTicketCountsRooms(event.previousTicket)) {
        rooms.add(room);
      }
    }
    return [...rooms];
  }

  /**
   * Subscribe once per pod to the global ticket-counts channel. Mirrors
   * setupPresenceSubscription — the Redis message router dispatches by channel name,
   * so no extra wiring is needed beyond registering the callback.
   */
  private async setupTicketCountsSubscription(): Promise<void> {
    try {
      logger.info('[TICKET-COUNTS] Setting up global ticket counts subscription...');

      await redisService.subscribeToTicketCountsEvents((event: TicketCountsEvent) => {
        this.handleTicketCountsEvent(event);
      });

      logger.info('[TICKET-COUNTS] Global ticket counts subscription active');
    } catch (error) {
      logger.error('[TICKET-COUNTS] Error setting up ticket counts subscription:', error);
    }
  }

  /**
   * Deliver a ticket-counts event to this pod's sockets. Rooms are derived here rather
   * than carried on the wire so the mapping stays in one place; it is a pure function of
   * the ticket, so every pod computes the same set.
   */
  private handleTicketCountsEvent(event: TicketCountsEvent): void {
    // Worker processes subscribe too but hold no sockets — nothing to deliver to.
    if (!this.io) {
      logger.debug(
        `[TICKET-COUNTS] Received event for ticket ${event.ticket.id} but this process has no websocket server — nothing to deliver`,
      );
      return;
    }

    const rooms = this.collectTicketCountsRooms(event);
    const io = this.io;

    // Counted before emitting, so the log says how many sockets actually received it
    // rather than how many rooms we shouted into.
    let recipients = 0;
    const perRoom: string[] = [];
    for (const room of rooms) {
      const size = io.sockets.adapter.rooms.get(room)?.size ?? 0;
      recipients += size;
      perRoom.push(`${room}=${size}`);
      // A form field's text is storage ciphertext: re-encrypted per socket, as handleUserEvent does.
      // Either way only sockets of the ticket's own workspace get it, whoever joined the room.
      if (this.requiresRecipientTransform(event)) {
        const socketIds = Array.from(io.sockets.adapter.rooms.get(room) ?? []);
        void this.emitPerRecipient(socketIds, event.ticket.workspaceId, 'ticket_counts_room_updated', event, (recipientEvent) => recipientEvent, { kind: 'ticket', id: event.ticket.id });
      } else {
        this.gate.sendToRoom(room, event.ticket.workspaceId, 'ticket_counts_room_updated', event);
      }
    }

    if (recipients > 0) {
      logger.info(
        `[TICKET-COUNTS] Delivered ${event.operation} for ticket ${event.ticket.id} to ${recipients} socket(s) [${perRoom.join(' ')}]`,
      );
      return;
    }

    logger.debug(
      `[TICKET-COUNTS] No local subscribers for ticket ${event.ticket.id} [${perRoom.join(' ')}]`,
    );
  }

  async broadcastToUser(userId: string, event: string, data: any): Promise<void> {
    if (!this.io) {
      logger.warn('WebSocket server not initialized');
      return;
    }

    // Get user's active connections
    const connections = await redisService.getUserConnections(userId);
    const workspaceId = await this.userWorkspaceId(userId);
    for (const socketId of connections) {
      this.gate.sendToSocketId(socketId, workspaceId, event, data);
    }
  }

  async getConnectedUsers(): Promise<number> {
    if (!this.io) return 0;

    const sockets = await this.io.fetchSockets();
    return sockets.length;
  }

  async isUserOnline(userId: string): Promise<boolean> {
    try {
      const connections = await redisService.getUserConnections(userId);
      return connections.length > 0;
    } catch (error) {
      logger.warn(`[WebSocketService] Failed to check online status for user ${userId}`, { error });
      return false;
    }
  }

  // Workflow subscription handlers (room-based with Redis pub/sub bridge)
  private getTicketCountsRoomName(type: TicketCountsRoomType, id: string): string {
    return `ticket-counts:${type}:${id}`;
  }

  private getTicketCountsRooms(ticket: {
    boardId: string | null;
    projectId: string | null;
    assignedTo: string | null;
    createdBy: string | null;
    userGroupId: string | null;
  }): string[] {
    const rooms = new Set<string>();

    if (ticket.projectId) {
      rooms.add(this.getTicketCountsRoomName('project', ticket.projectId));
    }

    if (ticket.boardId) {
      rooms.add(this.getTicketCountsRoomName('board', ticket.boardId));
    }

    const userIds = [ticket.assignedTo, ticket.createdBy].filter(
      (value): value is string => typeof value === 'string' && value.length > 0,
    );
    for (const userId of userIds) {
      rooms.add(this.getTicketCountsRoomName('user', userId));
    }

    if (ticket.userGroupId) {
      rooms.add(this.getTicketCountsRoomName('group', ticket.userGroupId));
    }

    return [...rooms];
  }

  /**
   * Whether the socket user can see this project, board or group. A socket has no request context,
   * so the read runs as the user and the table's own ACL decides, as for their HTTP requests.
   */
  private async canSeeTicketCountsEntity(scope: SocketScope, kind: 'project' | 'board' | 'group', id: string): Promise<boolean> {
    const identity = await getUserIdentityData(scope.userId, scope.workspaceId);
    if (!identity) return false;
    return runInRequestContext(identityRequest(identity), async () => {
      const select = { id: true } as const;
      const row =
        kind === 'project'
          ? await db.project.findUnique({ where: { id }, select })
          : kind === 'board'
            ? await db.board.findUnique({ where: { id }, select })
            : await db.userGroup.findUnique({ where: { id }, select });
      return row !== null;
    });
  }

  private async handleTicketCountsSubscription(socket: AuthenticatedSocket, room: string): Promise<void> {
    if (!room || typeof room !== 'string') {
      logger.warn(
        `[TICKET-COUNTS] Ignored subscribe with no room from user ${socket.userId} (socket ${socket.id})`,
      );
      return;
    }

    // Only allow well-formed ticket-counts rooms — never an arbitrary room string.
    if (!WebSocketService.TICKET_COUNTS_ROOM_PATTERN.test(room)) {
      logger.warn(`[TICKET-COUNTS] Rejected malformed room "${room}" from user ${socket.userId}`);
      return;
    }
    // A user may only subscribe to their OWN per-user ticket-counts room. Consequently the
    // "view a teammate's tickets" board (?assignee=<other>) gets no live count pushes;
    // it still renders from the REST snapshot. Re-opening it needs a same-workspace
    // membership check.
    if (room.startsWith('ticket-counts:user:') && room !== `ticket-counts:user:${socket.userId}`) {
      logger.warn(`[TICKET-COUNTS] Rejected cross-user room "${room}" from user ${socket.userId}`);
      return;
    }

    // Project/board/group rooms: only for an entity the socket user can see. Its pushes carry
    // every ticket's stage, status, assignee and creator in that entity.
    const [, kind, entityId] = room.split(':');
    if (kind === 'project' || kind === 'board' || kind === 'group') {
      const scope = this.socketScope(socket);
      const visible = scope ? await this.canSeeTicketCountsEntity(scope, kind, entityId).catch(() => false) : false;
      if (!visible) {
        logger.warn(`[TICKET-COUNTS] Rejected room "${room}" not visible to user ${socket.userId}`);
        return;
      }
    }

    socket.join(room);

    // Logged because its ABSENCE is the whole diagnosis. A subscribe frame can leave the
    // browser and never reach a handler (Socket.IO drops events with no listener bound,
    // and these handlers are registered after handleConnection's awaits), in which case
    // the client believes it is subscribed and silently receives nothing forever. If the
    // client sent a subscribe and no line below exists for that socket, that is what
    // happened.
    const members = this.io?.sockets.adapter.rooms.get(room)?.size ?? 0;
    logger.info(
      `[TICKET-COUNTS] Socket ${socket.id} (user ${socket.userId}) joined "${room}" — room now has ${members} member(s)`,
    );
  }

  private handleTicketCountsUnsubscription(socket: AuthenticatedSocket, room: string): void {
    // As on subscribe: only rooms of this kind, never an arbitrary room string.
    if (!room || !WebSocketService.TICKET_COUNTS_ROOM_PATTERN.test(room)) return;

    socket.leave(room);

    const members = this.io?.sockets.adapter.rooms.get(room)?.size ?? 0;
    logger.info(
      `[TICKET-COUNTS] Socket ${socket.id} (user ${socket.userId}) left "${room}" — room now has ${members} member(s)`,
    );
  }

  // Desk label unread badges: one room per channel. The payload carries no user data,
  // but joining still requires channel participation — the same gate as the
  // GET/POST /conversation-labels/unread-counts endpoints — so a socket can't watch
  // another desk's activity.
  private getLabelUnreadCountsRoomName(channelId: string): string {
    return `label-unread-counts:channel:${channelId}`;
  }

  /**
   * Per-process coalescing window for label-unread publishes. A single write fans out to
   * several producers (ticketService, ticketRepository, the tickets side-effect handler,
   * email ingest), and every publish makes every socket in the room refetch the grouped
   * count. Collapsing a channel's calls into one trailing publish per window bounds that
   * refetch rate per desk regardless of write volume.
   */
  private static readonly LABEL_UNREAD_COUNTS_COALESCE_MS = 1_000;
  private pendingLabelUnreadCountsPublishes = new Set<string>();

  broadcastLabelUnreadCountsUpdate(channelId: string): void {
    if (!channelId) return;
    // Already scheduled for this window: the trailing publish covers this write too, since
    // clients refetch the full count rather than applying a delta.
    if (this.pendingLabelUnreadCountsPublishes.has(channelId)) return;
    this.pendingLabelUnreadCountsPublishes.add(channelId);

    const timer = setTimeout(() => {
      this.pendingLabelUnreadCountsPublishes.delete(channelId);
      this.publishLabelUnreadCountsUpdate(channelId);
    }, WebSocketService.LABEL_UNREAD_COUNTS_COALESCE_MS);
    // Don't hold a worker or test process open just to deliver a badge refresh.
    timer.unref?.();
  }

  private publishLabelUnreadCountsUpdate(channelId: string): void {
    // Published, not emitted — mirrors broadcastTicketCountsUpdate. Room
    // membership lives in each pod's in-memory Socket.IO adapter, and many
    // producers run in the worker process (desk auto-label automations, label
    // backfill) where `this.io` is null. The event goes out on Redis and comes
    // back to EVERY pod through setupLabelUnreadCountsSubscription, which does
    // the local emit.
    const event: LabelUnreadCountsEvent = {
      channelId,
      timestamp: new Date().toISOString(),
    };

    logger.debug(
      `[LABEL-UNREAD-COUNTS] Publishing update for channel ${channelId} to room ${this.getLabelUnreadCountsRoomName(channelId)}`,
    );

    void redisService.broadcastLabelUnreadCountsEvent(event);
  }

  private async setupLabelUnreadCountsSubscription(): Promise<void> {
    try {
      logger.info('[LABEL-UNREAD-COUNTS] Setting up global label unread counts subscription...');

      await redisService.subscribeToLabelUnreadCountsEvents((event: LabelUnreadCountsEvent) => {
        this.handleLabelUnreadCountsEvent(event);
      });

      logger.info('[LABEL-UNREAD-COUNTS] Global label unread counts subscription active');
    } catch (error) {
      logger.error('[LABEL-UNREAD-COUNTS] Error setting up label unread counts subscription:', error);
    }
  }

  private handleLabelUnreadCountsEvent(event: LabelUnreadCountsEvent): void {
    // Worker processes subscribe too but hold no sockets — nothing to deliver to.
    if (!this.io) {
      logger.debug(
        `[LABEL-UNREAD-COUNTS] Received event for channel ${event.channelId} but this process has no websocket server — nothing to deliver`,
      );
      return;
    }

    const room = this.getLabelUnreadCountsRoomName(event.channelId);

    // Counted before emitting, so the log says how many sockets actually
    // received it (mirrors handleTicketCountsEvent).
    const recipients = this.gate.sendToRoom(room, this.labelUnreadCountsRoomWorkspaces.get(room), 'label_unread_counts_updated', event);

    if (recipients > 0) {
      logger.debug(
        `[LABEL-UNREAD-COUNTS] Delivered update for channel ${event.channelId} to ${recipients} socket(s) [${room}=${recipients}]`,
      );
      return;
    }

    logger.debug(
      `[LABEL-UNREAD-COUNTS] No local subscribers for channel ${event.channelId} [${room}=0]`,
    );
  }

  private async handleLabelUnreadCountsSubscription(
    socket: AuthenticatedSocket,
    room: string,
  ): Promise<void> {
    if (!room || typeof room !== 'string') {
      logger.warn(
        `[LABEL-UNREAD-COUNTS] Ignored subscribe with no room from user ${socket.userId} (socket ${socket.id})`,
      );
      return;
    }

    // Only allow well-formed label-unread-counts rooms — never an arbitrary room string.
    if (!WebSocketService.LABEL_UNREAD_COUNTS_ROOM_PATTERN.test(room)) {
      logger.warn(`[LABEL-UNREAD-COUNTS] Rejected malformed room "${room}" from user ${socket.userId}`);
      return;
    }

    const channelId = room.slice('label-unread-counts:channel:'.length);
    if (!(await this.isLabelUnreadCountsChannelMember(socket, channelId))) {
      logger.warn(
        `[LABEL-UNREAD-COUNTS] Rejected subscribe to "${room}" from user ${socket.userId}: not a member of the channel`,
      );
      return;
    }

    // The membership check found the channel in the socket's workspace, so that is the channel's.
    this.labelUnreadCountsRoomWorkspaces.set(room, socket.workspaceId!);
    socket.join(room);

    // Logged because its ABSENCE is the whole diagnosis (same reason as
    // ticket-counts): a subscribe frame can leave the browser and never reach
    // this handler, leaving the client subscribed-in-name-only forever.
    const members = this.io?.sockets.adapter.rooms.get(room)?.size ?? 0;
    logger.info(
      `[LABEL-UNREAD-COUNTS] Socket ${socket.id} (user ${socket.userId}) joined "${room}" — room now has ${members} member(s)`,
    );
  }

  /** Mirrors assertChannelMembership: same workspace AND a channel participant (fail-closed). */
  private async isLabelUnreadCountsChannelMember(
    socket: AuthenticatedSocket,
    channelId: string,
  ): Promise<boolean> {
    try {
      const scope = this.socketScope(socket);
      if (!scope) return false;
      const channel = await findChannelForSocketData(scope, channelId);
      if (!channel || channel.workspaceId !== scope.workspaceId) return false;
      return await isChannelParticipantForSocketData(scope, channelId);
    } catch (error) {
      logger.error(`[LABEL-UNREAD-COUNTS] Membership check failed for channel ${channelId}:`, error);
      return false;
    }
  }

  private handleLabelUnreadCountsUnsubscription(socket: AuthenticatedSocket, room: string): void {
    // As on subscribe: only rooms of this kind, never an arbitrary room string.
    if (!room || !WebSocketService.LABEL_UNREAD_COUNTS_ROOM_PATTERN.test(room)) return;

    socket.leave(room);

    const members = this.io?.sockets.adapter.rooms.get(room)?.size ?? 0;
    logger.info(
      `[LABEL-UNREAD-COUNTS] Socket ${socket.id} (user ${socket.userId}) left "${room}" — room now has ${members} member(s)`,
    );
  }

  // Debug method to get subscription stats
  getSubscriptionStats(): {
    socketSubscriptions: number;
    sessionSubscribers: number;
    redisStats: any;
  } {
    const redisStats = redisService.getSubscriptionStats();
    return {
      socketSubscriptions: this.socketSubscriptions.size,
      sessionSubscribers: this.sessionSubscribers.size,
      redisStats
    };
  }


  broadcastZeroFallbackConfig(config: { fallbackEnabled: boolean; allowMutations: boolean; pollIntervalMs: number }): void {
    if (!this.io) {
      logger.warn('⚠️ [ZERO-FALLBACK] WebSocket server not initialized, cannot broadcast');
      return;
    }
    redisService.broadcastZeroFallbackConfigUpdate(config).catch(error => {
      logger.error('❌ [ZERO-FALLBACK] Failed to broadcast via Redis:', error);
    });
    
    logger.info(`📢 [ZERO-FALLBACK] Broadcasted config via Redis: fallbackEnabled=${config.fallbackEnabled}, allowMutations=${config.allowMutations}, pollIntervalMs=${config.pollIntervalMs}`);
  }

  private async setupZeroFallbackConfigSubscription(): Promise<void> {
    try {
      await redisService.subscribeToZeroFallbackConfigUpdates((config) => {
        this.handleZeroFallbackConfigUpdate(config);
      });

      logger.info('✅ [ZERO-FALLBACK] Fallback config subscription established successfully');
    } catch (error) {
      logger.error('❌ [ZERO-FALLBACK] Error setting up fallback config subscription:', error);
    }
  }

  private handleZeroFallbackConfigUpdate(config: { fallbackEnabled: boolean; allowMutations: boolean; pollIntervalMs: number; timestamp: Date }): void {
    try {
      if (!this.io) {
        logger.warn('⚠️ [ZERO-FALLBACK] WebSocket server not initialized, cannot broadcast to local clients');
        return;
      }
      this.gate.sendToEveryone('zero_fallback_config_updated', {
        fallbackEnabled: config.fallbackEnabled,
        allowMutations: config.allowMutations,
        pollIntervalMs: config.pollIntervalMs
      });
      
      logger.info(`✅ [ZERO-FALLBACK] Broadcasted config update to all local clients: fallbackEnabled=${config.fallbackEnabled}, allowMutations=${config.allowMutations}, pollIntervalMs=${config.pollIntervalMs}`);
    } catch (error) {
      logger.error('❌ [ZERO-FALLBACK] Error broadcasting config update to local clients:', error);
    }
  }
}

// Export singleton instance
export const websocketService = new WebSocketService();
