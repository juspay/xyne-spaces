import { createContext, useContext } from 'react';
import {
  attachmentViewerActor,
  type AttachmentViewerRef,
} from '../../machines/attachmentViewerMachine';

const AttachmentViewerContext = createContext<AttachmentViewerRef>(attachmentViewerActor);

export const AttachmentViewerProvider = AttachmentViewerContext.Provider;

export const useAttachmentViewer = (): AttachmentViewerRef => useContext(AttachmentViewerContext);
