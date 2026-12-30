import { Directory, File, Paths } from 'expo-file-system';

import {
  isHttpUrl,
  resolveProfilePictureRequestUrl,
  sanitizeCacheKey,
} from '@/src/components/ui/avatar/avatar.utils';
import { cacheMtlsRemoteFileByType, deleteCacheDirectory } from '@/src/utils/mtlsDiskCache';

const AVATAR_CACHE_DIRECTORY = 'lotus-notification-avatars';
const AVATAR_CACHE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif'] as const;

let avatarCacheDir: Directory | null = null;
const inflight = new Map<string, Promise<string | null>>();
/** Bumped at sign-out, so a download started before it keeps nothing. */
let signOutCount = 0;

function getAvatarCacheDir(): Directory {
  if (!avatarCacheDir) {
    avatarCacheDir = new Directory(Paths.cache, AVATAR_CACHE_DIRECTORY);
    avatarCacheDir.create({ intermediates: true, idempotent: true });
  }
  return avatarCacheDir;
}

/** For sign-out. */
export function clearNotificationAvatarCache(): void {
  signOutCount += 1;
  inflight.clear();
  avatarCacheDir = null;
  deleteCacheDirectory(AVATAR_CACHE_DIRECTORY);
}

function deleteQuietly(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // The system clears the cache folder in the end.
  }
}

function guessExtension(picturePath: string, contentType?: string): string {
  const lowerPath = picturePath.toLowerCase();
  if (lowerPath.endsWith('.png')) return 'png';
  if (lowerPath.endsWith('.webp')) return 'webp';
  if (lowerPath.endsWith('.gif')) return 'gif';
  if (lowerPath.endsWith('.jpeg') || lowerPath.endsWith('.jpg')) return 'jpg';

  const ct = contentType?.toLowerCase() ?? '';
  if (ct.includes('png')) return 'png';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('gif')) return 'gif';
  return 'jpg';
}

function readCachedAvatarUri(cacheKey: string): string | null {
  const baseName = sanitizeCacheKey(cacheKey);
  const dir = getAvatarCacheDir();

  for (const ext of AVATAR_CACHE_EXTENSIONS) {
    const file = new File(dir, `${baseName}.${ext}`);
    if (file.exists) {
      return file.uri;
    }
  }

  return null;
}

async function fetchProtectedAvatarUri(
  userId: string,
  picturePath: string,
): Promise<string | null> {
  const cacheKey = `${userId}:${picturePath}`;
  const cached = readCachedAvatarUri(cacheKey);
  if (cached) return cached;

  const existing = inflight.get(cacheKey);
  if (existing) return existing;

  const startedAt = signOutCount;
  const promise = (async (): Promise<string | null> => {
    try {
      const { uri } = await cacheMtlsRemoteFileByType({
        url: resolveProfilePictureRequestUrl(userId, picturePath),
        directory: getAvatarCacheDir(),
        baseName: sanitizeCacheKey(cacheKey),
        extensionFor: mimeType => guessExtension(picturePath, mimeType ?? undefined),
      });
      // Signed out while it downloaded: the picture belongs to the account that left.
      if (signOutCount !== startedAt) {
        deleteQuietly(uri);
        return null;
      }
      return uri;
    } catch {
      return null;
    } finally {
      if (signOutCount === startedAt) inflight.delete(cacheKey);
    }
  })();

  inflight.set(cacheKey, promise);
  return promise;
}

/**
 * Resolve a sender avatar URI for iOS communication notifications.
 * Public URLs pass through; storage paths are fetched via mTLS and cached locally.
 */
export async function resolveNotificationAvatarUri(
  senderId: string | undefined,
  senderPicture: string | undefined,
): Promise<string | undefined> {
  const picture = senderPicture?.trim();
  if (!picture) return undefined;

  if (isHttpUrl(picture) || /^file:\/\//i.test(picture)) {
    return picture;
  }

  if (!senderId) return undefined;

  const localUri = await fetchProtectedAvatarUri(senderId, picture);
  return localUri ?? undefined;
}
