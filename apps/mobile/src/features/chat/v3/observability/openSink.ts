import { logChatOpenSummary } from '@/src/features/chat/v2/chatOpenTimingLogger';
import {
  reportActivityChatSkeletonShown,
  reportActivityListReady,
  reportActivityMessageHighlighted,
} from '@/src/observability/logging/activity/reportActivityOpenMarks';
import {
  abandonChatOpenSkeleton,
  beginChatOpenSkeleton,
  completeChatOpenSkeleton,
} from '@/src/observability/logging/chat/chatOpenSkeleton';
import { emitChatOpenSkeletonCompleted } from '@/src/observability/logging/chat/emitChatOpenSkeletonCompleted';
import {
  reportNotificationChatSkeletonShown,
  reportNotificationListReady,
  reportNotificationMessageHighlighted,
  reportNotificationOpenLanded,
} from '@/src/observability/logging/notification/reportNotificationOpenMarks';
import { Event, logger } from '@/src/utils/logger';

import type { OpenSink } from './openCycle';

// Telemetry must never break an open.
const guarded =
  <Args extends unknown[]>(report: (...args: Args) => void) =>
  (...args: Args): void => {
    try {
      report(...args);
    } catch {
      // Dropped on purpose.
    }
  };

/** V3's open telemetry through the loggers V2 uses, so the same dashboards see it. */
export const openSink: OpenSink = {
  timing: guarded((level, fields) => logger[level](Event.LOTUS_CHAT_OPEN_TIMING, fields)),
  summary: guarded(logChatOpenSummary),
  skeletonShown: guarded(({ channelId, identityKey, surface, isNotification }) => {
    reportNotificationChatSkeletonShown({ channelId });
    reportActivityChatSkeletonShown({ channelId });
    beginChatOpenSkeleton({
      identityKey,
      surface,
      entry: isNotification ? 'notification' : 'direct',
    });
  }),
  revealed: guarded(({ channelId, identityKey, surface, highlight, landing }) => {
    reportNotificationListReady({ channelId });
    reportActivityListReady({ channelId });
    if (highlight) {
      reportNotificationMessageHighlighted({ channelId, ...highlight });
      reportActivityMessageHighlighted({ channelId, ...highlight });
    }
    emitChatOpenSkeletonCompleted(completeChatOpenSkeleton({ identityKey, surface }));
    if (landing) reportNotificationOpenLanded(landing, { channelId });
  }),
  abandoned: guarded(({ identityKey, surface }) => {
    emitChatOpenSkeletonCompleted(abandonChatOpenSkeleton({ identityKey, surface }));
  }),
};
