import { createStorageService, setStorageLogger, type StorageConfig, type StorageService, type UploadOptions, type UploadResult } from '@xyne/storage';
import { config } from '../../config/env';
import { logger } from '../../utils/logger';
import { withRetry } from '../../utils/retry';
import { SafeStorageService, type SealedFileSource } from './safeStorageService';

setStorageLogger(logger);

function storageProvider(): StorageConfig['provider'] {
  const provider = config.fileStorage.provider;
  return provider === 's3' || provider === 'azure' ? provider : 'gcs';
}

/** Backend wiring for the shared @xyne/storage provider factory. */
function buildStorageConfig(): StorageConfig {
  const isEnvTestOrDevelopment = config.env === 'development' || config.isTestEnv;

  return {
    provider: storageProvider(),
    gcs: {
      projectId: config.gcs.projectId,
      bucketName: config.gcs.bucketName,
      ...(isEnvTestOrDevelopment && config.gcs.fakeGcsHost
        ? { apiEndpoint: `http://${config.gcs.fakeGcsHost}` }
        : {}),
    },
    s3: {
      region: config.s3.region,
      bucketName: config.s3.bucketName,
      ...(config.s3.endpoint ? { endpoint: config.s3.endpoint } : {}),
      ...(config.s3.accessKeyId
        ? { accessKeyId: config.s3.accessKeyId, secretAccessKey: config.s3.secretAccessKey }
        : {}),
    },
    azure: {
      containerName: config.azure.containerName,
      ...(config.azure.accountName ? { accountName: config.azure.accountName } : {}),
      ...(config.azure.endpoint ? { endpoint: config.azure.endpoint } : {}),
      ...(config.azure.connectionString ? { connectionString: config.azure.connectionString } : {}),
      ...(config.azure.sasToken ? { sasToken: config.azure.sasToken } : {}),
    },
  };
}

/**
 * GCS buckets whose new objects stay unencrypted, each with the reason. Every other GCS bucket
 * is wrapped in SafeStorageService, so a file written through getStorageService() is encrypted
 * under its workspace storage key unless its bucket is listed here.
 */
const UNENCRYPTED_BUCKETS: ReadonlyMap<string, string> = new Map<string, string>([
  [config.gcs.canvasVersionsBucketName, 'each canvas version is encrypted by Enc under its canvas store key before upload'],
].filter((entry): entry is [string, string] => !!entry[0]));

function withEncryption(service: StorageService, bucketName: string): StorageService {
  const { enableStorageEncryption, enableStorageDecryption, storageFileChunkSize } = config.enc;
  if (storageProvider() !== 'gcs' || UNENCRYPTED_BUCKETS.has(bucketName)) return service;
  if (!enableStorageEncryption && !enableStorageDecryption) return service;
  return new SafeStorageService(service, {
    encryptWrites: enableStorageEncryption,
    // Objects this process encrypts must stay readable by it.
    decryptReads: enableStorageEncryption || enableStorageDecryption,
    chunkSize: storageFileChunkSize,
  });
}

const cache = new Map<string, StorageService>();
let defaultService: StorageService | null = null;
let initPromise: Promise<void> | null = null;

/**
 * Ensure the default storage bucket exists.
 * In dev/test with fake-gcs-server, buckets aren't pre-created.
 */
export async function initStorage(): Promise<void> {
  if (!initPromise) {
    initPromise = withRetry(() => getStorageService().ensureBucketExists(), 'storage.ensureBucketExists')
      .catch(err => {
        logger.error('[StorageServiceFactory] Failed to ensure bucket exists:', err);
        initPromise = null; // allow retry
      });
  }
  return initPromise;
}

/**
 * Get a storage service instance based on current config (STORAGE_PROVIDER).
 * Instances are cached per bucket.
 */
export function getStorageService(bucketName?: string | null): StorageService {
  if (!bucketName) {
    if (!defaultService) {
      defaultService = withEncryption(createStorageService(buildStorageConfig()), config.gcs.bucketName);
      logger.info(`[StorageServiceFactory] Created default ${config.fileStorage.provider} service`);
    }
    return defaultService;
  }

  const key = `${config.fileStorage.provider}:${bucketName}`;
  if (!cache.has(key)) {
    cache.set(key, withEncryption(createStorageService(buildStorageConfig(), bucketName), bucketName));
    logger.info(`[StorageServiceFactory] Created ${config.fileStorage.provider} service for bucket: ${bucketName}`);
  }
  return cache.get(key)!;
}

/** Convenience: default singleton based on config */
export const storageService: StorageService = getStorageService();

/**
 * A sealed file stored in the default bucket as `workspaceId`'s storage container, never opened here
 * (SafeStorageService.uploadSealed). Refused where storage is not encrypted.
 */
export function uploadSealedFile(source: SealedFileSource, workspaceId: string, options: UploadOptions): Promise<UploadResult> {
  if (!(storageService instanceof SafeStorageService)) {
    return Promise.reject(new Error('A sealed file is stored only while storage encryption is on'));
  }
  return storageService.uploadSealed(source, workspaceId, options);
}
