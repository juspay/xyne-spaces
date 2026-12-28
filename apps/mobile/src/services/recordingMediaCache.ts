import * as FileSystem from 'expo-file-system/legacy';

/**
 * Where played and downloaded recordings are kept on the phone: the Recordings list's
 * (`recordingService`) and a call's own recordings (`callDetailService`). Both are named
 * after the call id, so one call's files can be found and removed.
 */
export const RECORDINGS_CACHE_DIR = 'recordings';
export const CALL_RECORDINGS_CACHE_DIR = 'call-recordings';

function cacheDir(name: string): string | null {
  return FileSystem.cacheDirectory ? `${FileSystem.cacheDirectory}${name}` : null;
}

async function deleteQuietly(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}

/**
 * Removes a deleted recording's audio from the phone, so it can't be played or copied
 * from the device after it is gone everywhere else.
 */
export async function deleteCachedRecordingMedia(callId: string): Promise<void> {
  const name = encodeURIComponent(callId);
  const recordings = cacheDir(RECORDINGS_CACHE_DIR);
  const callRecordings = cacheDir(CALL_RECORDINGS_CACHE_DIR);
  const deletions: Promise<void>[] = [];
  if (recordings) {
    deletions.push(
      deleteQuietly(`${recordings}/${name}.m4a`),
      deleteQuietly(`${recordings}/${name}.mp4`),
    );
  }
  if (callRecordings) {
    // One file per recording session of the call: `<callId>-<recordingId>.<ext>`.
    const files = await FileSystem.readDirectoryAsync(callRecordings).catch((): string[] => []);
    for (const file of files) {
      if (file.startsWith(`${name}-`)) deletions.push(deleteQuietly(`${callRecordings}/${file}`));
    }
  }
  await Promise.all(deletions);
}

/** Sign-out: every played or downloaded recording belongs to the account leaving. */
export async function clearRecordingMediaCache(): Promise<void> {
  await Promise.all(
    [RECORDINGS_CACHE_DIR, CALL_RECORDINGS_CACHE_DIR]
      .map(cacheDir)
      .filter((dir): dir is string => dir !== null)
      .map(deleteQuietly),
  );
}
