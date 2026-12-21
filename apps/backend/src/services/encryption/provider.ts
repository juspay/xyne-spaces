import type { FieldFacts } from '@xyne/spec';
import { config } from '@/config/env';
import type {
  ClientEncryptionConfig,
  RegisterTransitKeyInput,
  RegisterTransitKeyResult,
  ResendTransitKeyCodeResult,
  VerifyTransitKeyResult,
  ComposeInput,
  ComposeItemResult,
  DeriveFactsInput,
  EncryptBatchItem,
  EncryptedFieldConfig,
  RequestRules,
  EncryptionProvider,
  FileChunksResult,
  GenerateKeyInput,
  GenerateStorageKeyInput,
  MatchKeywordsInput,
  MatchTextInput,
  ExtractFileInput,
  ExtractFileResult,
  CanvasIndexChunksInput,
  CanvasIndexChunksResult,
  OpenFileChunksInput,
  OpenPlaintextFileChunksInput,
  ProvisionEntityInput,
  ProvisionEntityResult,
  SealEventInput,
  IssueSttTicketsInput,
  SttTickets,
  SealFileChunksInput,
  StorageObjectKey,
  TransformRequestInput,
  TransformRequestResult,
  TransitCaller,
  TransitEncryptResult,
  TransitKeyOwner,
  TransitServerKeys,
  WrappedKey,
  YSweetDocKey,
  SealYSweetDocKeyInput,
  CallStorageKey,
  RecordingStorageKey,
  SealCallStorageKeyInput,
  OpenTranscriptionSessionInput,
  TranscriptionSession,
  SealRecordingStorageKeyInput,
  OpenCanvasContentKeyResult,
  OpenCanvasContentKeyInput,
  GrantCanvasKeyToIngressInput,
  CanvasProxyGrant,
  ComposeCanvasAnswer,
  ComposeCanvasInput,
  ComposeCanvasItem,
} from './types';

function unsupported(operation: string): never {
  throw new Error(`Encryption provider does not support "${operation}"`);
}

const provider: EncryptionProvider = {
  async getClientConfig(): Promise<ClientEncryptionConfig> {
    if (!config.enc.clientEncryptionEnabled && !config.enc.apiClientEncryptionEnabled) {
      return {
        encryptedFields: {},
        clientEncryptionEnabled: false,
        apiClientEncryptionEnabled: false,
      };
    }
    return unsupported('getClientConfig');
  },

  async getEncryptedFieldsConfig(): Promise<Record<string, EncryptedFieldConfig>> {
    if (!config.enc.enableDbEncryption && !config.enc.enableDbDecryption) return {};
    return unsupported('getEncryptedFieldsConfig');
  },

  // No encryption service here: no manifest gates the typed routes, they run as built.
  async getRequestRules(): Promise<RequestRules | null> {
    return null;
  },

  async getTransitServerKeys(): Promise<TransitServerKeys> {
    return unsupported('getTransitServerKeys');
  },

  async registerTransitKey(_input: RegisterTransitKeyInput): Promise<RegisterTransitKeyResult> {
    return unsupported('registerTransitKey');
  },

  async verifyTransitKey(_input: { authToken: string; challengeId: string; sealedCode: string }): Promise<VerifyTransitKeyResult> {
    return unsupported('verifyTransitKey');
  },

  async resendTransitKeyCode(_input: { authToken: string; challengeId: string }): Promise<ResendTransitKeyCodeResult> {
    return unsupported('resendTransitKeyCode');
  },

  async discardTransitKeyChallenge(_input: { authToken: string; challengeId: string }): Promise<void> {
    return unsupported('discardTransitKeyChallenge');
  },

  async transitClientKey(_owner: TransitKeyOwner): Promise<string | undefined> {
    if (!config.enc.clientEncryptionEnabled && !config.enc.apiClientEncryptionEnabled) return undefined;
    return unsupported('transitClientKey');
  },

  async deleteTransitClientKeys(ids: { workspaceAccessIds: string[]; sessionIds: string[] }): Promise<void> {
    if (!config.enc.clientEncryptionEnabled && !config.enc.apiClientEncryptionEnabled) return;
    if (ids.workspaceAccessIds.length === 0 && ids.sessionIds.length === 0) return;
    return unsupported('deleteTransitClientKeys');
  },

  async encryptBatch(items: EncryptBatchItem[]): Promise<string[]> {
    if (!config.enc.enableDbEncryption) return items.map((item) => item.value);
    return unsupported('encryptBatch');
  },

  // Disabled 2026-12-17: the backend no longer decrypts (no callers; enc-rust's batch-decrypt route is disabled too).
  // async decryptBatch(values: string[]): Promise<string[]> {
  //   if (!config.enc.enableDbEncryption) return values;
  //   return unsupported('decryptBatch');
  // },

  async encryptResponse<T>(body: T, _caller: TransitCaller): Promise<TransitEncryptResult<T>> {
    if (!config.enc.apiClientEncryptionEnabled) return { body };
    return unsupported('encryptResponse');
  },

  async decryptRequest<T>(body: T, _caller: TransitCaller): Promise<T> {
    if (!config.enc.apiClientEncryptionEnabled) return body;
    return unsupported('decryptRequest');
  },

  async transformRequest<T>(input: TransformRequestInput<T>): Promise<TransformRequestResult<T>> {
    if (!config.enc.apiClientEncryptionEnabled) return { body: input.body };
    return unsupported('transformRequest');
  },

  async deriveFacts(_input: DeriveFactsInput): Promise<FieldFacts[]> {
    return unsupported('deriveFacts');
  },

  async compose(_input: ComposeInput): Promise<ComposeItemResult[]> {
    return unsupported('compose');
  },

  async matchKeywords(_input: MatchKeywordsInput): Promise<Record<string, string[]>> {
    return unsupported('matchKeywords');
  },

  async matchText(_input: MatchTextInput): Promise<string[]> {
    return unsupported('matchText');
  },

  async notificationPreviewForLogin(_workspaceAccessId: string, _preview: string): Promise<string> {
    return unsupported('notificationPreviewForLogin');
  },

  async transformResponse<T>(body: T, _caller: TransitCaller, _workspaceId: string | undefined): Promise<TransitEncryptResult<T>> {
    if (!config.enc.apiClientEncryptionEnabled) return { body };
    return unsupported('transformResponse');
  },

  async initializeOrg(_orgId: string): Promise<void> {
    if (!config.enc.orgProvisionEnabled) return;
    return unsupported('initializeOrg');
  },

  async provisionEntity(_input: ProvisionEntityInput): Promise<void> {
    if (!_input.canvasId && !config.enc.workspaceProvisionEnabled) return;
    return unsupported('provisionEntity');
  },

  async backfillEntities(_items: ProvisionEntityInput[]): Promise<ProvisionEntityResult[]> {
    if (!config.enc.workspaceProvisionEnabled) {
      return _items.map((item) => ({
        entityId: item.entityId,
        entityType: item.entityType,
        ok: false,
        message: 'Workspace encryption is not enabled',
      }));
    }
    return unsupported('backfillEntities');
  },

  async generateStorageKey(_input: GenerateStorageKeyInput): Promise<StorageObjectKey> {
    return unsupported('generateStorageKey');
  },

  async unwrapStorageKeys(wrappedKeys: string[], _workspaceId: string): Promise<Buffer[]> {
    if (wrappedKeys.length === 0) return [];
    return unsupported('unwrapStorageKeys');
  },

  async sealYSweetDocKey(_input: SealYSweetDocKeyInput): Promise<YSweetDocKey> {
    return unsupported('sealYSweetDocKey');
  },

  async sealCallStorageKey(_input: SealCallStorageKeyInput): Promise<CallStorageKey> {
    return unsupported('sealCallStorageKey');
  },

  async openTranscriptionSession(_input: OpenTranscriptionSessionInput): Promise<TranscriptionSession> {
    return unsupported('openTranscriptionSession');
  },

  async sealRecordingStorageKey(_input: SealRecordingStorageKeyInput): Promise<RecordingStorageKey> {
    return unsupported('sealRecordingStorageKey');
  },


  async sealEvent(_input: SealEventInput): Promise<{ sealed: string }> {
    return unsupported('sealEvent');
  },
  async issueSttTickets(_input: IssueSttTicketsInput): Promise<SttTickets> {
    return unsupported('issueSttTickets');
  },
  async sealFileChunks(_input: SealFileChunksInput): Promise<FileChunksResult> {
    return unsupported('sealFileChunks');
  },

  async openFileChunksForTransit(_input: OpenFileChunksInput): Promise<FileChunksResult> {
    return unsupported('openFileChunksForTransit');
  },

  async decryptFileChunks(_input: OpenPlaintextFileChunksInput): Promise<FileChunksResult> {
    return unsupported('decryptFileChunks');
  },

  async extractFile(_input: ExtractFileInput): Promise<ExtractFileResult> {
    return unsupported('extractFile');
  },

  async canvasIndexChunks(_input: CanvasIndexChunksInput): Promise<CanvasIndexChunksResult> {
    return unsupported('canvasIndexChunks');
  },


  async generateKey(_input: GenerateKeyInput): Promise<WrappedKey> {
    return unsupported('generateKey');
  },

  async openCanvasContentKey(_input: OpenCanvasContentKeyInput): Promise<OpenCanvasContentKeyResult> {
    if (!config.ysweet.contentEncryption) return { wrappedKey: null };
    return unsupported('openCanvasContentKey');
  },

  async grantCanvasKeyToIngress(_input: GrantCanvasKeyToIngressInput): Promise<CanvasProxyGrant | null> {
    return unsupported('grantCanvasKeyToIngress');
  },

  async composeCanvas<T extends ComposeCanvasItem>(_input: ComposeCanvasInput<T>): Promise<ComposeCanvasAnswer<T>> {
    return unsupported('composeCanvas');
  },

  async getTransitClientManifest(
    _params: { tag: string } & TransitCaller,
  ): Promise<{ clientManifest: string } | null> {
    if (!config.enc.apiClientEncryptionEnabled) return null;
    return unsupported('getTransitClientManifest');
  },
};

export function getEncryptionProvider(): EncryptionProvider {
  return provider;
}
