import { toast } from 'sonner';
import { callService } from './callService';
import { NoTranscriptError, recordingService } from '../Recording/recordingService';
import { blobToBase64 } from '../clients/fileFetchService';
import { copyFetchedTextToClipboard } from '../../utils/clipboardUtils';
import { reactNativeBridge } from '../../utils/reactNativeBridge';
import { logger, Event as Logger } from '../../utils/logger';

/**
 * Downloads a call's transcript as .txt (via the native app when inside it), with toasts.
 * Duplicates useCallHistory's transcript handlers; point those here to keep one copy.
 */
export async function downloadCallTranscript(externalId: string): Promise<void> {
  try {
    const response = await callService.downloadTranscript(externalId);
    const blob = new Blob([response.data], { type: 'text/plain' });
    const fileName = `call_transcript_${externalId}_${new Date().toISOString().split('T')[0]}.txt`;

    if (reactNativeBridge.isAvailable()) {
      try {
        const base64Data = await blobToBase64(blob);
        const mimeType = response.contentType || blob.type || 'application/octet-stream';
        if (reactNativeBridge.saveFileToDevice({ fileName, mimeType, base64Data })) return;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to download transcript';
        logger.error(Logger.API_OPERATIONAL_ERROR, {
          message: 'Failed to download transcript on mobile device',
          error: errorMessage,
        });
        toast.error(errorMessage, { id: 'download-transcript' });
        return;
      }
    }

    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);

    logger.info(Logger.API_CALL_SUCCESSFUL, {
      message: 'Transcript download completed',
      bytes: blob.size,
      fileName,
    });
    toast.success('Transcript downloaded', { id: 'download-transcript' });
  } catch (error) {
    logger.error(Logger.API_CALL_FAILED, {
      message: 'Failed to download transcript',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    // Axios interceptor already extracts the error message from response.data.error
    const errorMessage = error instanceof Error ? error.message : 'Failed to download transcript';
    toast.error(errorMessage, { id: 'download-transcript' });
  }
}

/** A call's transcript onto the clipboard, with the shared toasts. */
export async function copyCallTranscript(externalId: string): Promise<void> {
  try {
    await copyFetchedTextToClipboard(() => recordingService.getCopyableTranscript(externalId));
    toast.success('Transcript copied', { id: 'copy-transcript' });
  } catch (error) {
    if (error instanceof NoTranscriptError) {
      toast.error('No transcript to copy', { id: 'copy-transcript' });
      return;
    }
    logger.error(Logger.API_CALL_FAILED, {
      message: 'Failed to copy transcript',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    toast.error('Could not copy the transcript', { id: 'copy-transcript' });
  }
}
