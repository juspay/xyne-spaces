export type { StorageService, UploadOptions, UploadResult, DeleteResult, FileMetadata, ListedFile } from '@xyne/storage';
export { getStorageService, storageService, initStorage, uploadSealedFile, fileForEgressGateway } from './storageServiceFactory';
export type { SealedFileSource } from './safeStorageService';
