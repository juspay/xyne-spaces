import { useCallback, useEffect } from 'react';
import type { RemoteParticipant, Room } from 'livekit-client';
import { RoomEvent } from 'livekit-client';
import { z } from 'zod';
import { logger, Logger } from '../../../utils/logger';
import {
  addCallWhiteboardStroke,
  appendCallWhiteboardPoint,
  CALL_WHITEBOARD_TOPIC,
  completeCallWhiteboardStroke,
  getAllCallWhiteboardStrokes,
  getCallWhiteboardDeletedPages,
  getCallWhiteboardDeletedStrokes,
  getCallWhiteboardPages,
  getCallWhiteboardState,
  mergeCallWhiteboardState,
  sendCallWhiteboardEvent,
  type CallWhiteboardWireMessage,
} from '../../../stores/callWhiteboardStore';

interface CallWhiteboardSyncProps {
  room: Room | null;
}

// Refused, not clamped: clamping gives each peer a different value.
const MAX_CLOCK_SKEW_MS = 60_000;
const remoteTimeSchema = z.number().refine(time => time <= Date.now() + MAX_CLOCK_SKEW_MS);

const STROKE_MESSAGE_LIMIT = { burst: 600, perSecond: 300 };
const CONTROL_MESSAGE_LIMIT = { burst: 10, perSecond: 2 };

type MessageBuckets = Map<string, { tokens: number; at: number }>;

function takeToken(
  buckets: MessageBuckets,
  sender: string,
  limit: { burst: number; perSecond: number },
): boolean {
  const now = performance.now();
  const bucket = buckets.get(sender) ?? { tokens: limit.burst, at: now };
  bucket.tokens = Math.min(
    limit.burst,
    bucket.tokens + ((now - bucket.at) / 1000) * limit.perSecond,
  );
  bucket.at = now;
  buckets.set(sender, bucket);
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

const idSchema = z.string().min(1).max(256);

const whiteboardPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

const whiteboardPageSchema = z.object({
  id: idSchema,
  label: z.string().max(16),
  order: z.number(),
  createdAt: remoteTimeSchema,
  createdBy: idSchema,
});

const whiteboardStrokeSchema = z.object({
  id: idSchema,
  pageId: idSchema,
  participantIdentity: idSchema,
  points: z.array(whiteboardPointSchema),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  width: z.number().min(1).max(28),
  tool: z.enum(['pen', 'eraser']),
  isComplete: z.boolean(),
});

const whiteboardBaseMessageSchema = {
  participantIdentity: z.string(),
  timestamp: remoteTimeSchema,
};

const whiteboardMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('WHITEBOARD_STROKE_BEGIN'),
    ...whiteboardBaseMessageSchema,
    stroke: whiteboardStrokeSchema,
  }),
  z.object({
    type: z.literal('WHITEBOARD_STROKE_POINT'),
    ...whiteboardBaseMessageSchema,
    pageId: idSchema,
    strokeId: idSchema,
    point: whiteboardPointSchema,
  }),
  z.object({
    type: z.literal('WHITEBOARD_STROKE_END'),
    ...whiteboardBaseMessageSchema,
    pageId: idSchema,
    strokeId: idSchema,
    stroke: whiteboardStrokeSchema.optional(),
  }),
  z.object({
    type: z.literal('WHITEBOARD_CLEAR'),
    ...whiteboardBaseMessageSchema,
    pageId: idSchema,
  }),
  z.object({
    type: z.literal('WHITEBOARD_STROKE_DELETE'),
    ...whiteboardBaseMessageSchema,
    pageId: idSchema,
    strokeId: idSchema,
  }),
  z.object({
    type: z.literal('WHITEBOARD_PAGE_CREATE'),
    ...whiteboardBaseMessageSchema,
    page: whiteboardPageSchema,
    activePageId: z.string(),
  }),
  z.object({
    type: z.literal('WHITEBOARD_PAGE_SELECT'),
    ...whiteboardBaseMessageSchema,
    pageId: idSchema,
  }),
  z.object({
    type: z.literal('WHITEBOARD_PAGE_DELETE'),
    ...whiteboardBaseMessageSchema,
    participantName: z.string().optional(),
    savedBeforeDelete: z.boolean().optional(),
    pageId: idSchema,
    nextActivePageId: z.string(),
  }),
  z.object({
    type: z.literal('WHITEBOARD_VISIBILITY'),
    ...whiteboardBaseMessageSchema,
    isOpen: z.boolean(),
  }),
  z.object({
    type: z.literal('WHITEBOARD_SYNC_REQUEST'),
    ...whiteboardBaseMessageSchema,
  }),
  z.object({
    type: z.literal('WHITEBOARD_SYNC_STATE'),
    ...whiteboardBaseMessageSchema,
    pages: z.array(whiteboardPageSchema),
    activePageId: z.string(),
    isOpen: z.boolean(),
    strokes: z.array(whiteboardStrokeSchema),
    deletedPageIds: z.record(idSchema, remoteTimeSchema).optional(),
    deletedStrokeIds: z.record(idSchema, remoteTimeSchema).optional(),
  }),
]);

export function CallWhiteboardSync({ room }: CallWhiteboardSyncProps): null {
  const participantIdentity = room?.localParticipant.identity ?? 'unknown';

  const publishWhiteboardEvent = useCallback(
    (message: CallWhiteboardWireMessage): void => {
      if (!room) return;
      const reliable = message.type !== 'WHITEBOARD_STROKE_POINT';
      void room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(message)), {
        reliable,
        topic: CALL_WHITEBOARD_TOPIC,
      });
    },
    [room],
  );

  useEffect(() => {
    if (!room) return;

    const strokeBuckets: MessageBuckets = new Map();
    const controlBuckets: MessageBuckets = new Map();

    const handleDataReceived = (
      payload: Uint8Array,
      participant?: RemoteParticipant,
      _kind?: unknown,
      topic?: string,
    ): void => {
      if (topic !== CALL_WHITEBOARD_TOPIC) return;

      const senderIdentity = participant?.identity;
      if (!senderIdentity || senderIdentity === participantIdentity) return;
      if (!takeToken(strokeBuckets, senderIdentity, STROKE_MESSAGE_LIMIT)) return;

      let rawMessage: unknown;
      const payloadText = new TextDecoder().decode(payload);
      try {
        rawMessage = JSON.parse(payloadText);
      } catch (error) {
        logger.warn(Logger.Event.FRONTEND_ERROR, {
          feature: 'call-whiteboard',
          reason: 'invalid-whiteboard-message',
          error: error instanceof Error ? error.message : String(error),
          payloadPreview: payloadText.slice(0, 100),
        });
        return;
      }

      const parsedMessage = whiteboardMessageSchema.safeParse(rawMessage);
      if (!parsedMessage.success) {
        logger.warn(Logger.Event.FRONTEND_ERROR, {
          feature: 'call-whiteboard',
          reason: 'invalid-whiteboard-message-structure',
          error: parsedMessage.error.message,
          payloadPreview: payloadText.slice(0, 100),
        });
        return;
      }

      const message = parsedMessage.data as CallWhiteboardWireMessage;
      if (message.participantIdentity !== senderIdentity) {
        logger.warn(Logger.Event.FRONTEND_ERROR, {
          feature: 'call-whiteboard',
          reason: 'whiteboard-sender-identity-mismatch',
          claimedIdentity: message.participantIdentity,
          senderIdentity,
        });
        return;
      }
      if (
        !message.type.startsWith('WHITEBOARD_STROKE_') &&
        !takeToken(controlBuckets, senderIdentity, CONTROL_MESSAGE_LIMIT)
      ) {
        return;
      }

      switch (message.type) {
        case 'WHITEBOARD_STROKE_BEGIN':
          addCallWhiteboardStroke({
            ...message.stroke,
            participantIdentity: senderIdentity,
          });
          break;
        case 'WHITEBOARD_STROKE_POINT':
          appendCallWhiteboardPoint(
            message.strokeId,
            message.point,
            message.pageId,
            senderIdentity,
          );
          break;
        case 'WHITEBOARD_STROKE_END':
          completeCallWhiteboardStroke(
            message.strokeId,
            message.pageId,
            message.stroke
              ? {
                  ...message.stroke,
                  participantIdentity: senderIdentity,
                }
              : undefined,
          );
          break;
        case 'WHITEBOARD_CLEAR':
          sendCallWhiteboardEvent({ type: 'clear', pageId: message.pageId });
          break;
        case 'WHITEBOARD_STROKE_DELETE':
          sendCallWhiteboardEvent({
            type: 'deleteStroke',
            pageId: message.pageId,
            strokeId: message.strokeId,
            timestamp: message.timestamp,
          });
          break;
        case 'WHITEBOARD_PAGE_CREATE':
          sendCallWhiteboardEvent({
            type: 'addPage',
            page: {
              ...message.page,
              createdBy: senderIdentity,
            },
            activate: true,
            timestamp: message.timestamp,
          });
          break;
        case 'WHITEBOARD_PAGE_SELECT':
          sendCallWhiteboardEvent({
            type: 'selectPage',
            pageId: message.pageId,
            timestamp: message.timestamp,
          });
          break;
        case 'WHITEBOARD_PAGE_DELETE':
          sendCallWhiteboardEvent({
            type: 'deletePage',
            pageId: message.pageId,
            nextActivePageId: message.nextActivePageId,
            timestamp: message.timestamp,
            deletedBy: participant.name || senderIdentity,
            ...(message.savedBeforeDelete && { savedBeforeDelete: true }),
          });
          break;
        case 'WHITEBOARD_VISIBILITY':
          sendCallWhiteboardEvent({
            type: 'setOpen',
            isOpen: message.isOpen,
            timestamp: message.timestamp,
          });
          break;
        case 'WHITEBOARD_SYNC_REQUEST': {
          const whiteboardState = getCallWhiteboardState();
          publishWhiteboardEvent({
            type: 'WHITEBOARD_SYNC_STATE',
            participantIdentity,
            pages: getCallWhiteboardPages(),
            activePageId: whiteboardState.activePageId,
            isOpen: whiteboardState.isOpen,
            strokes: getAllCallWhiteboardStrokes(),
            deletedPageIds: getCallWhiteboardDeletedPages(),
            deletedStrokeIds: getCallWhiteboardDeletedStrokes(),
            timestamp: Date.now(),
          });
          break;
        }
        case 'WHITEBOARD_SYNC_STATE':
          mergeCallWhiteboardState({
            incomingPages: message.pages,
            incomingStrokes: message.strokes,
            activePageId: message.activePageId,
            ...(message.deletedPageIds && { deletedPageIds: message.deletedPageIds }),
            ...(message.deletedStrokeIds && { deletedStrokeIds: message.deletedStrokeIds }),
            timestamp: message.timestamp,
          });
          sendCallWhiteboardEvent({
            type: 'setOpen',
            isOpen: message.isOpen,
            timestamp: message.timestamp,
          });
          break;
      }
    };

    room.on(RoomEvent.DataReceived, handleDataReceived);
    publishWhiteboardEvent({
      type: 'WHITEBOARD_SYNC_REQUEST',
      participantIdentity,
      timestamp: Date.now(),
    });

    return (): void => {
      room.off(RoomEvent.DataReceived, handleDataReceived);
    };
  }, [participantIdentity, publishWhiteboardEvent, room]);

  return null;
}
