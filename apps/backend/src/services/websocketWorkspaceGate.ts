import type { Server as SocketIOServer, Socket } from 'socket.io';
import { logger } from '@/utils/logger';

/** The socket fields the gate decides on; set by the websocket auth middleware from the token. */
export type GatedSocket = Socket & { workspaceId?: string; authSessionId?: string };

/**
 * Auth sessions known to have entered one workspace (auth_session_workspace_access), as read by
 * authSessionService.workspaceLogins for that same workspace.
 */
export type WorkspaceSessionLogins = ReadonlySet<string>;

/**
 * Events that carry no tenant data and go to every socket of the deployment. Adding one here
 * is a reviewed change; anything with a workspace in it goes through sendToRoom/sendToSocket.
 */
const DEPLOYMENT_WIDE_EVENTS = ['zero_fallback_config_updated'] as const;
export type DeploymentWideEvent = (typeof DEPLOYMENT_WIDE_EVENTS)[number];

/**
 * The only code in apps/backend that sends to a socket (scripts/validate-socket-workspace-gate.sh
 * blocks emits anywhere else). Every send names the workspace its data belongs to, and a socket
 * gets it only if it is authenticated in that workspace: the workspace of its token, or one its
 * auth session has entered, when the caller passes those logins. Rooms are routing only: a socket
 * from another workspace that got into a room still receives nothing.
 */
export class WebSocketWorkspaceGate {
  constructor(private readonly getIo: () => SocketIOServer | null) {}

  isAuthenticatedIn(
    socket: GatedSocket,
    workspaceId: string | null | undefined,
    sessionLogins?: WorkspaceSessionLogins,
  ): boolean {
    if (!workspaceId) return false;
    if (socket.workspaceId === workspaceId) return true;
    return !!socket.authSessionId && !!sessionLogins?.has(socket.authSessionId);
  }

  sendToSocket(
    socket: GatedSocket,
    workspaceId: string | null | undefined,
    event: string,
    data: unknown,
    sessionLogins?: WorkspaceSessionLogins,
  ): boolean {
    if (!this.isAuthenticatedIn(socket, workspaceId, sessionLogins)) {
      logger.warn(`[WS-GATE] Not sending ${event} to socket ${socket.id}: not authenticated in workspace ${workspaceId ?? '(none)'}`);
      return false;
    }
    socket.emit(event, data);
    return true;
  }

  /** A socket on this pod, by id; false when it is not connected here. */
  sendToSocketId(
    socketId: string,
    workspaceId: string | null | undefined,
    event: string,
    data: unknown,
    sessionLogins?: WorkspaceSessionLogins,
  ): boolean {
    const socket = this.getIo()?.sockets.sockets.get(socketId) as GatedSocket | undefined;
    if (!socket) return false;
    return this.sendToSocket(socket, workspaceId, event, data, sessionLogins);
  }

  /** This pod's members of `room` that are authenticated in `workspaceId`; returns how many got it. */
  sendToRoom(
    room: string,
    workspaceId: string | null | undefined,
    event: string,
    data: unknown,
    options: { exceptSocketId?: string } = {},
  ): number {
    const io = this.getIo();
    if (!io) return 0;
    const recipients = this.authorizedRoomMembers(room, workspaceId).filter((id) => id !== options.exceptSocketId);
    if (recipients.length === 0) return 0;
    // One encode for the whole set; socket ids are rooms in Socket.IO.
    io.to(recipients).emit(event, data);
    return recipients.length;
  }

  /** Socket ids in `room` on this pod that may receive `workspaceId` data; the rest are logged. */
  authorizedRoomMembers(room: string, workspaceId: string | null | undefined): string[] {
    const io = this.getIo();
    const members = io?.sockets.adapter.rooms.get(room);
    if (!io || !members) return [];
    const authorized: string[] = [];
    for (const socketId of members) {
      const socket = io.sockets.sockets.get(socketId) as GatedSocket | undefined;
      if (socket && this.isAuthenticatedIn(socket, workspaceId)) {
        authorized.push(socketId);
      } else if (socket) {
        logger.warn(`[WS-GATE] Skipping socket ${socketId} in room ${room}: not authenticated in workspace ${workspaceId ?? '(none)'}`);
      }
    }
    return authorized;
  }

  /** A fixed message with no tenant data, e.g. a failed request; any socket may get it. */
  sendError(socket: GatedSocket, event: 'error' | 'subscription_error', message: string): void {
    socket.emit(event, { message });
  }

  /** Tells a client its events are refused for `retryAfterMs`; no tenant data, any socket may get it. */
  sendRateLimited(socket: GatedSocket, retryAfterMs: number): void {
    socket.emit('rate_limited', { retryAfterMs });
  }

  sendToEveryone(event: DeploymentWideEvent, data: unknown): void {
    this.getIo()?.emit(event, data);
  }
}
