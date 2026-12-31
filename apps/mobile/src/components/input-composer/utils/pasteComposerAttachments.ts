import { Alert } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import { v4 as uuidv4 } from 'uuid';

import type { ComposerAttachment } from '../input-composer.types';
import type { DraftAttachmentUploadResult } from '@/src/hooks/useDraftAttachments';
import { getAttachmentRejectionReason } from './attachmentPolicy';
import { applyUploadResultsToAttachments, getFirstUploadFailure } from './attachments';
import { assertAttachmentCountWithinLimit } from './attachmentPolicy';
import { PASTED_IMAGE_DIRECTORY } from './composer-attachments-picker';

type PastedImageLike = {
  uri: string;
  type: string;
  width: number;
  height: number;
};

const mimeToExtension = (mimetype: string): string => {
  if (mimetype === 'image/png') return 'png';
  if (mimetype === 'image/gif') return 'gif';
  if (mimetype === 'image/webp') return 'webp';
  return 'jpg';
};

const mergeAttachmentsById = (
  current: ComposerAttachment[],
  incoming: ComposerAttachment[],
): ComposerAttachment[] => {
  if (incoming.length === 0) return current;

  const byId = new Map(current.map(item => [item.attachmentId, item]));
  for (const attachment of incoming) {
    byId.set(attachment.attachmentId, attachment);
  }

  const merged = Array.from(byId.values());
  assertAttachmentCountWithinLimit(0, merged.length);
  return merged;
};

/** Deletes the text input's copy of a pasted picture, also for a box that takes no pictures. */
const deletePastedImage = ({ uri }: Pick<PastedImageLike, 'uri'>): void => {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // The system clears its temporary folder in the end.
  }
};

/**
 * The text input saves a pasted picture in the system's temporary folder, which sign-out does not
 * clear. Moved into a folder of the app's own that it does (clearPickedFiles); when that fails the
 * copy is deleted and the picture skipped, so none is left behind.
 */
const keepPastedImage = (uri: string): string | null => {
  const file = new File(uri);
  try {
    const directory = new Directory(Paths.cache, PASTED_IMAGE_DIRECTORY);
    directory.create({ intermediates: true, idempotent: true });
    const destination = new File(directory, file.name);
    file.moveSync(destination, { overwrite: true });
    return destination.uri;
  } catch {
    deletePastedImage({ uri });
    return null;
  }
};

const pastedImageToComposerAttachment = async (
  pasted: PastedImageLike,
): Promise<ComposerAttachment | null> => {
  const uri = keepPastedImage(pasted.uri);
  if (!uri) return null;
  const image = { ...pasted, uri };
  const mimetype = image.type?.startsWith('image/') ? image.type : 'image/jpeg';
  const fileInfo = await FileSystem.getInfoAsync(image.uri);
  if (!fileInfo.exists || !('size' in fileInfo) || !fileInfo.size) return null;

  const attachment: ComposerAttachment = {
    attachmentId: uuidv4(),
    originalFilename: `pasted-image-${Date.now()}.${mimeToExtension(mimetype)}`,
    mimetype,
    size: fileInfo.size,
    width: image.width,
    height: image.height,
    localUri: image.uri,
    thumbnailUri: image.uri,
    source: 'gallery',
    status: 'local',
  };

  const rejectionReason = getAttachmentRejectionReason(attachment);
  if (rejectionReason) {
    throw new Error(rejectionReason);
  }

  return attachment;
};

const pastedImagesToComposerAttachments = async (
  images: readonly PastedImageLike[],
): Promise<ComposerAttachment[]> => {
  const attachments = await Promise.all(images.map(pastedImageToComposerAttachment));
  return attachments.filter((attachment): attachment is ComposerAttachment => attachment !== null);
};

type IngestComposerAttachmentsArgs = {
  newAttachments: ComposerAttachment[];
  existingAttachments: readonly ComposerAttachment[];
  setAttachments: (updater: (prev: ComposerAttachment[]) => ComposerAttachment[]) => void;
  uploadDraftAttachments: (
    attachments: ComposerAttachment[],
    channelId: string,
    conversationId?: string | null,
  ) => Promise<DraftAttachmentUploadResult[]>;
  conversationId: string;
  threadId?: string | null;
};

const ingestComposerAttachments = async ({
  newAttachments,
  existingAttachments,
  setAttachments,
  uploadDraftAttachments,
  conversationId,
  threadId,
}: IngestComposerAttachmentsArgs): Promise<void> => {
  if (newAttachments.length === 0) return;

  assertAttachmentCountWithinLimit(existingAttachments.length, newAttachments.length);

  setAttachments(prev => mergeAttachmentsById(prev, newAttachments));

  const uploadResults = await uploadDraftAttachments(
    newAttachments,
    conversationId,
    threadId && threadId.length > 0 ? threadId : null,
  );

  setAttachments(prev =>
    applyUploadResultsToAttachments(mergeAttachmentsById(prev, newAttachments), uploadResults),
  );

  const firstFailure = getFirstUploadFailure(uploadResults);
  if (firstFailure !== undefined) {
    Alert.alert('Attachment upload failed', firstFailure);
  }
};

export {
  deletePastedImage,
  ingestComposerAttachments,
  mergeAttachmentsById,
  pastedImagesToComposerAttachments,
};
export type { PastedImageLike };
