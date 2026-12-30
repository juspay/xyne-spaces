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
  DlpDetectInput,
  DlpRevealInput,
  DlpRevealResult,
  DlpTokenizeRowInput,
  DlpTokenizeRowResult,
  DlpVerifyResult,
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
  ProvisionEntityInput,
  ProvisionEntityResult,
  LivekitAnswer,
  AppSecretAnswer,
  SealEventInput,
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
  GrantCanvasKeyInput,
  CanvasProxyGrant,
  ComposeCanvasAnswer,
  CanvasMarkdownForClawInput,
  ComposeCanvasInput,
  ComposeCanvasItem,
} from './types';

function unsupported(operation: string): never {
  throw new Error(`Encryption provider does not support "${operation}"`);
}

/** A request to the encryption service that it answered with an error: the status and its JSON body. */
export class ProviderRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** The encryption service's JSON error body, when it sent one. */
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ProviderRequestError';
  }
}

const provider: EncryptionProvider = {
  async getClientConfig(): Promise<ClientEncryptionConfig> {
    if (!config.enc.enableDbEncryption) {
      return {
        encryptedFields: {},
        clientEncryptionEnabled: false,
        apiClientEncryptionEnabled: false,
      };
    }
    return unsupported('getClientConfig');
  },

  async getEncryptedFieldsConfig(): Promise<Record<string, EncryptedFieldConfig>> {
    if (!config.enc.enableDbEncryption) return {};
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
    if (!config.enc.enableDbEncryption) return undefined;
    return unsupported('transitClientKey');
  },

  async deleteTransitClientKeys(ids: { workspaceAccessIds: string[] }): Promise<void> {
    if (!config.enc.enableDbEncryption) return;
    if (ids.workspaceAccessIds.length === 0) return;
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

  async transformRequest<T>(input: TransformRequestInput<T>): Promise<TransformRequestResult<T>> {
    if (!config.enc.enableDbEncryption) return { body: input.body };
    return unsupported('transformRequest');
  },

  async deriveFacts(_input: DeriveFactsInput): Promise<FieldFacts[]> {
    return unsupported('deriveFacts');
  },

  async compose(_input: ComposeInput): Promise<ComposeItemResult[]> {
    return unsupported('compose');
  },

  // DLP needs encryption: this build has none, so these are never reached (dlpConfigured() is false).
  async dlpTokenizeRow(_input: DlpTokenizeRowInput): Promise<DlpTokenizeRowResult> {
    return unsupported('dlpTokenizeRow');
  },
  async dlpReveal(_input: DlpRevealInput): Promise<DlpRevealResult> {
    return unsupported('dlpReveal');
  },
  async dlpVerify(_input: { workspaceId: string; tokens: string[] }): Promise<DlpVerifyResult> {
    return unsupported('dlpVerify');
  },
  async dlpDetect(_input: DlpDetectInput): Promise<{ found: boolean[] }> {
    return unsupported('dlpDetect');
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

  async splitWorkflowForm(_input: { entityId: string; value: string }): Promise<Record<string, unknown>> {
    return unsupported('splitWorkflowForm');
  },

  async sealWorkflowCredential(_input: { entityId: string; hosts: readonly string[]; values?: readonly string[]; secrets?: readonly string[] }): Promise<{ hosts: string[]; values: string[]; secrets: string[] }> {
    return unsupported('sealWorkflowCredential');
  },

  async transformResponse<T>(body: T, _caller: TransitCaller, _workspaceId: string | undefined): Promise<TransitEncryptResult<T>> {
    if (!config.enc.enableDbEncryption) return { body };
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
  async answerLivekit(_input: SealEventInput): Promise<LivekitAnswer> {
    return unsupported('answerLivekit');
  },
  async answerAppSecret(_input: SealEventInput): Promise<AppSecretAnswer> {
    return unsupported('answerAppSecret');
  },
  async sealFileChunks(_input: SealFileChunksInput): Promise<FileChunksResult> {
    return unsupported('sealFileChunks');
  },

  async openFileChunksForTransit(_input: OpenFileChunksInput): Promise<FileChunksResult> {
    return unsupported('openFileChunksForTransit');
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

  async grantCanvasKey(_input: GrantCanvasKeyInput): Promise<CanvasProxyGrant | null> {
    return unsupported('grantCanvasKey');
  },

  async composeCanvas<T extends ComposeCanvasItem>(_input: ComposeCanvasInput<T>): Promise<ComposeCanvasAnswer<T>> {
    return unsupported('composeCanvas');
  },

  async canvasMarkdownForClaw(_input: CanvasMarkdownForClawInput): Promise<string> {
    return unsupported('canvasMarkdownForClaw');
  },

  async getTransitClientManifest(
    _params: { tag: string } & TransitCaller,
  ): Promise<{ clientManifest: string; signature?: string } | null> {
    if (!config.enc.enableDbEncryption) return null;
    return unsupported('getTransitClientManifest');
  },
};

export function getEncryptionProvider(): EncryptionProvider {
  return provider;
}
