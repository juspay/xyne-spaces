import {
  createAttachmentViewer,
  type AttachmentRef,
  type AttachmentViewerRef,
} from '../../machines/attachmentViewerMachine';

export interface AttachmentTabPosition {
  attachments: readonly AttachmentRef[];
  index: number;
}

type PositionListener = (position: AttachmentTabPosition) => void;

interface LiveViewer {
  viewer: AttachmentViewerRef;
  stopListening: () => void;
}

const liveViewers = new Map<string, LiveViewer>();

export const ensureAttachmentTabViewer = (
  tabId: string,
  position: AttachmentTabPosition,
  onPositionChange: PositionListener,
): AttachmentViewerRef => {
  const live = liveViewers.get(tabId);
  if (live) return live.viewer;

  const viewer = createAttachmentViewer();
  let isOpened = false;
  let last = position;
  const subscription = viewer.subscribe(snapshot => {
    if (!isOpened || snapshot.value === 'closed') return;
    const { attachments, currentIndex } = snapshot.context;
    if (attachments === last.attachments && currentIndex === last.index) return;
    last = { attachments, index: currentIndex };
    onPositionChange(last);
  });
  viewer.send({ type: 'OPEN', attachments: [...position.attachments], startIndex: position.index });
  const opened = viewer.getSnapshot().context;
  last = { attachments: opened.attachments, index: opened.currentIndex };
  isOpened = true;
  liveViewers.set(tabId, { viewer, stopListening: () => subscription.unsubscribe() });
  return viewer;
};

export const disposeAttachmentTabViewer = (tabId: string): void => {
  const live = liveViewers.get(tabId);
  if (!live) return;
  live.stopListening();
  live.viewer.stop();
  liveViewers.delete(tabId);
};
