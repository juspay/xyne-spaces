export type { StorageService, UploadOptions, UploadResult, DeleteResult, FileMetadata, ListedFile } from '@xyne/storage';
export { getStorageService, storageService, initStorage, uploadSealedFile } from './storageServiceFactory';
export type { SealedFileSource } from './safeStorageService';
