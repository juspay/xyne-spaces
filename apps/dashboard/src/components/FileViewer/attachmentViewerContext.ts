import {
  attachmentViewerActor,
  type AttachmentViewerRef,
} from '../../machines/attachmentViewerMachine';

export const useAttachmentViewer = (): AttachmentViewerRef => attachmentViewerActor;
