import type { LiveArtifactLink } from '../utils/clawLiveArtifacts';
import {
  createMachine,
  createActor,
  fromPromise,
  assign,
  type ActorRefFrom,
  type SnapshotFrom,
} from 'xstate';
import { fetchFile } from '../services/clients/fileFetchService';
import {
  heicWebpDownloadUrl,
  isHeicAttachment,
  toWebpFilename,
} from '../services/heicAttachmentService';
import { MessageType } from '@xyne/shared';

export interface AttachmentRef {
  attachmentId: string;
  fileName: string;
  fileUrl: string;
  mimeType: string;
  fileSize: number;
  initialTime?: number;
  initialPage?: number;
  autoPlay?: boolean;
  thumbnailUrl?: string | null;

  sharedByAgent?: boolean;
  liveArtifact?: LiveArtifactLink;

  // Thread context
  conversationId?: string;
  channelId?: string;
  replyCount?: number;
  // Parent message data for showing synthetic message while thread loads
  parentMessage?: {
    messageId: string;
    senderId: string;
    content: string;
    createdAt: number;
    msgType: MessageType;
    hasAttachment?: boolean;
    attachments?: readonly {
      id: string;
      originalFilename: string;
      mimetype: string;
      size: number;
      thumbnailUrl?: string | null;
      uploadedByUserId: string;
    }[];
    reactions_md?: string | null;
    metadata?: unknown;
    edited?: boolean;
    isDeleted?: boolean;
    conversationId: string;
  };
}

/**
 * Check if mime type is a video that should use streaming
 * instead of full download
 */
const isVideoMimeType = (mimeType: string): boolean => {
  return mimeType.toLowerCase().startsWith('video/');
};

interface AttachmentViewerContext {
  attachments: AttachmentRef[];
  currentIndex: number;
  fileData: File | null;
  status: 'idle' | 'loading' | 'success' | 'error';
  error: string | null;
  retryCount: number;
  currentVideoTime?: number | undefined;
}

type AttachmentViewerEvent =
  | { type: 'OPEN'; attachments: AttachmentRef[]; startIndex?: number }
  | { type: 'UPDATE'; attachments: AttachmentRef[]; startIndex?: number }
  | { type: 'NEXT' }
  | { type: 'PREV' }
  | { type: 'CLOSE' }
  | { type: 'RETRY' }
  | { type: 'SET_VIDEO_TIME'; time: number };

const initialContext: AttachmentViewerContext = {
  attachments: [],
  currentIndex: 0,
  fileData: null,
  status: 'idle',
  error: null,
  retryCount: 0,
};

export const attachmentViewerMachine = createMachine(
  {
    id: 'attachmentViewer',
    initial: 'closed',
    types: {
      context: {} as AttachmentViewerContext,
      events: {} as AttachmentViewerEvent,
      guards: {} as { type: 'isOpenRoutedElsewhere' },
      actions: {} as { type: 'routeOpenElsewhere' },
    },
    context: initialContext,
    states: {
      closed: {
        on: {
          OPEN: [
            { guard: 'isOpenRoutedElsewhere', actions: 'routeOpenElsewhere' },
            {
              target: 'opening',
              actions: [
                assign({
                  attachments: ({ event }) => event.attachments,
                  currentIndex: ({ event }) => event.startIndex ?? 0,
                  fileData: null,
                  status: () => 'loading',
                  error: null,
                  retryCount: 0,
                  currentVideoTime: () => undefined,
                }),
              ],
            },
          ],
        },
      },
      opening: {
        invoke: {
          src: 'loadAttachment',
          input: ({ context }) => ({
            attachment: context.attachments[context.currentIndex],
          }),
          onDone: [
            {
              // If attachment is undefined, transition to waitingForData and wait for UPDATE event
              target: 'waitingForData',
              guard: ({ context }) => !context.attachments[context.currentIndex],
            },
            {
              target: 'viewing',
              actions: assign({
                fileData: ({ event }) => event.output as File | null,
                status: () => 'success',
                error: null,
              }),
            },
          ],
          onError: {
            target: 'error',
            actions: assign({
              error: ({ event }) =>
                event.error instanceof Error ? event.error.message : 'Failed to load file',
              status: () => 'error',
            }),
          },
        },
        // Handle UPDATE while loading - replace attachments and restart loading
        on: {
          UPDATE: {
            target: 'opening',
            reenter: true,
            actions: assign({
              attachments: ({ event }) => event.attachments,
              currentIndex: ({ event }) => event.startIndex ?? 0,
              fileData: null,
              status: () => 'loading',
              error: null,
              retryCount: 0,
            }),
          },
          // Allow closing during loading — the invoked actor is automatically cancelled
          // by XState when transitioning away from the `opening` state.
          CLOSE: {
            target: 'closed',
            actions: assign(({ context }) => ({
              ...initialContext,
              currentVideoTime: context.currentVideoTime,
            })),
          },
        },
      },
      waitingForData: {
        // Transient state when attachment data isn't available yet
        // Waits for UPDATE event with valid attachments
        on: {
          UPDATE: {
            target: 'opening',
            actions: assign({
              attachments: ({ event }) => event.attachments,
              currentIndex: ({ event }) => event.startIndex ?? 0,
              fileData: null,
              status: () => 'loading',
              error: null,
              retryCount: 0,
            }),
          },
          SET_VIDEO_TIME: {
            actions: assign({
              currentVideoTime: ({ event }) => event.time,
            }),
          },
          CLOSE: {
            target: 'closed',
            actions: assign(({ context }) => ({
              ...initialContext,
              currentVideoTime: context.currentVideoTime,
            })),
          },
        },
      },
      viewing: {
        on: {
          CLOSE: {
            target: 'closed',
            actions: assign(({ context }) => ({
              ...initialContext,
              currentVideoTime: context.currentVideoTime,
            })),
          },
          UPDATE: {
            target: 'opening',
            actions: assign({
              attachments: ({ event }) => event.attachments,
              currentIndex: ({ event }) => event.startIndex ?? 0,
              fileData: null,
              status: () => 'loading',
              error: null,
              retryCount: 0,
            }),
          },
          NEXT: {
            target: 'opening',
            guard: ({ context }) => context.currentIndex < context.attachments.length - 1,
            actions: [
              assign({
                attachments: ({ context }) => {
                  const newAttachments = [...context.attachments];
                  const currentAtt = newAttachments[context.currentIndex];
                  if (currentAtt && context.currentVideoTime !== undefined) {
                    currentAtt.initialTime = context.currentVideoTime;
                  }
                  return newAttachments;
                },
                currentIndex: ({ context }) => context.currentIndex + 1,
                fileData: null,
                status: () => 'loading',
                error: null,
              }),
            ],
          },
          PREV: {
            target: 'opening',
            guard: ({ context }) => context.currentIndex > 0,
            actions: [
              assign({
                attachments: ({ context }) => {
                  const newAttachments = [...context.attachments];
                  const currentAtt = newAttachments[context.currentIndex];
                  if (currentAtt && context.currentVideoTime !== undefined) {
                    currentAtt.initialTime = context.currentVideoTime;
                  }
                  return newAttachments;
                },
                currentIndex: ({ context }) => context.currentIndex - 1,
                fileData: null,
                status: () => 'loading',
                error: null,
              }),
            ],
          },
          SET_VIDEO_TIME: {
            actions: assign({
              currentVideoTime: ({ event }) => event.time,
            }),
          },
        },
      },
      error: {
        on: {
          UPDATE: {
            target: 'opening',
            actions: assign({
              attachments: ({ event }) => event.attachments,
              currentIndex: ({ event }) => event.startIndex ?? 0,
              fileData: null,
              status: () => 'loading',
              error: null,
              retryCount: 0,
            }),
          },
          RETRY: {
            target: 'opening',
            actions: assign(({ context }) => ({
              retryCount: context.retryCount + 1,
              error: null,
              status: 'loading' as const,
            })),
          },
          CLOSE: {
            target: 'closed',
            actions: assign(() => initialContext),
          },
        },
      },
    },
  },
  {
    guards: {
      isOpenRoutedElsewhere: () => false,
    },
    actions: {
      routeOpenElsewhere: () => undefined,
    },
    actors: {
      loadAttachment: fromPromise<File | null, { attachment: AttachmentRef | undefined }>(
        async ({ input }) => {
          // Return null instead of throwing - the guard in 'opening' state will handle this
          // by transitioning to 'waitingForData' state instead of error state
          if (!input.attachment) {
            return null;
          }
          const { attachmentId, fileName, mimeType } = input.attachment;

          // SHORT CIRCUIT: For video mime types, skip full download and use streaming
          // VideoViewer component uses the /stream endpoint directly, so we don't need
          // to download the full file via fetchFile at the start
          if (isVideoMimeType(mimeType)) {
            return null;
          }

          // HEIC cannot render from its original bytes in most browsers; fetch
          // the backend's lossy (q85) WebP rendition instead (generated + cached
          // server-side on first request).
          if (isHeicAttachment(mimeType, fileName)) {
            return fetchFile(
              heicWebpDownloadUrl(attachmentId),
              toWebpFilename(fileName),
              'image/webp',
            );
          }

          return fetchFile(attachmentId, fileName, mimeType);
        },
      ),
    },
  },
);

export interface AttachmentOpenRouter {
  accepts: (attachments: readonly AttachmentRef[], startIndex: number) => boolean;
  open: (attachments: AttachmentRef[], startIndex: number) => void;
}

const attachmentOpenRouters: AttachmentOpenRouter[] = [];

export const registerAttachmentOpenRouter = (router: AttachmentOpenRouter): (() => void) => {
  attachmentOpenRouters.push(router);
  return (): void => {
    const index = attachmentOpenRouters.lastIndexOf(router);
    if (index !== -1) attachmentOpenRouters.splice(index, 1);
  };
};

const routerFor = (
  attachments: readonly AttachmentRef[],
  startIndex: number,
): AttachmentOpenRouter | null => {
  for (let index = attachmentOpenRouters.length - 1; index >= 0; index -= 1) {
    const router = attachmentOpenRouters[index];
    if (router?.accepts(attachments, startIndex)) return router;
  }
  return null;
};

export const routeAttachmentOpen = (attachments: AttachmentRef[], startIndex: number): boolean => {
  const router = routerFor(attachments, startIndex);
  if (!router) return false;
  router.open(attachments, startIndex);
  return true;
};

export const attachmentViewerActor = createActor(
  attachmentViewerMachine.provide({
    guards: {
      isOpenRoutedElsewhere: ({ event }) =>
        event.type === 'OPEN' && routerFor(event.attachments, event.startIndex ?? 0) !== null,
    },
    actions: {
      routeOpenElsewhere: ({ event }) => {
        if (event.type !== 'OPEN') return;
        const startIndex = event.startIndex ?? 0;
        routerFor(event.attachments, startIndex)?.open(event.attachments, startIndex);
      },
    },
  }),
).start();

export type AttachmentViewerRef = ActorRefFrom<typeof attachmentViewerMachine>;

export type AttachmentViewerState = SnapshotFrom<typeof attachmentViewerMachine>;
