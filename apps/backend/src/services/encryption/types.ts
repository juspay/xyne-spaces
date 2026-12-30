import type { EncryptedTableConfig } from '@xyne/shared';
import type { DerivedFacts, FieldFacts, ExtractorParams, TextMatchMode } from '@xyne/spec';
import type { ProcessingResult } from '@/services/fileProcessor/types';
import type { CanvasBlob } from '@xyne/crypto/canvasBlob';

export type EncryptedFieldConfig = EncryptedTableConfig;

export type ClientEncryptionConfig = {
  encryptedFields: Record<string, EncryptedFieldConfig>;
  clientEncryptionEnabled: boolean;
  apiClientEncryptionEnabled: boolean;
};

/** One REQUEST rule of a client manifest, as the backend reads it (`GET /internal/encryption/request-rules`). */
export type RequestRule = {
  /** `<METHOD> /path`, as the contract's key. */
  route: string;
  /** The API's body is not transformed: its handler gets the request as sent. */
  skipTransform: boolean;
};

/**
 * Per manifest tag (`default`, `apps`, …), the active manifest's version and its REQUEST rules by
 * API name (`routeNames.of(contract)`). The typed framework gates every API by it: a skipTransform
 * rule runs no encryption step, any other rule goes through transform-request, no rule is refused.
 */
export type RequestRules = ReadonlyMap<string, { version: number; rules: ReadonlyMap<string, RequestRule>; runJson: ReadonlyMap<string, RunJsonRule> }>;

/**
 * A RUN_JSON rule of a client manifest (`workflowRun`): which text in a workflow run's saved JSON
 * stays plaintext, by key name (@xyne/spec StoredJsonKeyRule). The manifest is the one place it is
 * written; the backend seals run data by it and takes no list from anywhere else.
 */
export type RunJsonRule = {
  plaintextKeys: readonly string[];
  plaintextEndings: readonly string[];
  sealedUnder: readonly string[];
  /** Keys plaintext only below the dotted keys named (`form.fields` → `name`). */
  plaintextUnder: Readonly<Record<string, readonly string[]>>;
  /** Keys holding a URL stored with its address plain and the rest sealed piece by piece, as the step input split leaves it. */
  addressPlainKeys: readonly string[];
};

export type TransitServerKey = {
  version: number;
  /** Base64 uncompressed P-256 point. */
  publicKey: string;
};

/** The encryption service's key pairs' public halves; new ciphertext goes under `current`. */
export type TransitServerKeys = {
  current: number;
  keys: TransitServerKey[];
  /** From `server-keys` with the code mode on: the client seals it into its proof of possession. */
  popNonce?: string;
  /** Public half of the encryption service's signing key: the client checks the manifest's `signature` with it. */
  signingKey?: string;
};

/**
 * The requesting device as the backend reads it from the request headers. The code email shows it,
 * and the encryption service asks for a code only for `web` and `electron`: that scopes the
 * rollout, it is not a security check (a client or the backend can misreport it).
 */
export type TransitKeyDevice = { platform?: string; userAgent?: string; ip?: string };

/**
 * `POST /internal/transit/register-key`: the encryption service checks the client's proof of
 * possession and, unless the key is already the workspace login's (`wsa`, else the session), emails a code (TRANSIT_KEY_OTP_MODE).
 * The session, member and the address the code goes to come from `authToken`.
 */
export type RegisterTransitKeyInput = {
  authToken: string;
  /** Base64 P-256 point being registered. */
  clientKey: string;
  /** Proof of possession, opaque here. */
  pop?: string;
  device?: TransitKeyDevice;
};

export type RegisterTransitKeyResult =
  | { status: 'registered'; serverKeys: TransitServerKeys }
  | {
      status: 'verification_required';
      challengeId: string;
      maskedEmail: string;
      expiresAt: number;
      /** Short form of the key being verified; the client compares it with its own key's. */
      fingerprint: string;
      /** The code email sealed to the egress transit proxy: post it to `/deliver`, it cannot be read here. */
      sealedEmail?: string;
    }
  | { status: 'cooldown' | 'daily_cap' | 'email_failed' };

export type VerifyTransitKeyResult =
  | { status: 'verified'; serverKeys: TransitServerKeys }
  | { status: 'wrong_code'; attemptsLeft: number }
  | { status: 'expired' | 'locked' };

export type ResendTransitKeyCodeResult =
  | { status: 'sent'; challengeId: string; expiresAt: number; sealedEmail?: string }
  | { status: 'expired' | 'cooldown' | 'daily_cap' | 'email_failed' };

/** A canvas doc's storage key sealed to y-sweet (`grant`), and its wrapped form to store. */
export type YSweetDocKey = {
  wrappedKey: string;
  grant: string;
};

export type SealYSweetDocKeyInput = {
  workspaceId: string;
  docId: string;
  /**
   * How the encryption service finds the doc's key: `CSEK` by `keySha256` (a doc GCS still
   * encrypts with a customer-supplied key), `STORAGE` by `docId` (any other doc).
   */
  keyType: 'CSEK' | 'STORAGE';
  /** For `CSEK`: the digest GCS records for the doc's key (`customerEncryption.keySha256`). */
  keySha256?: string;
  /** The doc's stored wrapped key (`enc-wdek`), used only when its key has no record yet. */
  wrappedKey?: string;
  /** No object in GCS yet: make a new key. Without it an unknown doc gets 404. */
  create?: boolean;
};

export type EncryptBatchItem = {
  value: string;
  entityId: string;
  entityType: string;
};

export type ProvisionEntityInput = {
  entityId: string;
  orgId: string;
  entityType: string;
  /** `WORKSPACE_CANVAS` only, `entityId` the workspace: makes that canvas's CanvasContentKey if missing. */
  canvasId?: string;
};

export type ProvisionEntityResult = {
  entityId: string;
  entityType: string;
  ok: boolean;
  keyId?: string;
  message?: string;
};

export type GenerateStorageKeyInput = {
  workspaceId: string;
};

export type StorageObjectKey = {
  /** 32-byte AES-256 key for one storage object. Never persisted. */
  key: Buffer;
  /** `key` wrapped under the workspace storage key. */
  wrappedKey: string;
};

/**
 * The storage key of what the transcription agent writes for a call: `wrappedKey` to store
 * beside the object, and `grant`, the key for the agent's pinned key alone (derived with the
 * proxy lane's server key `keyVersion`). The backend relays it and cannot open it.
 */
export type CallStorageKey = {
  wrappedKey: string;
  grant: string;
  keyVersion: number;
};

export type SealCallStorageKeyInput = {
  workspaceId: string;
  /** The call's room name (externalId), as for the `CALL` key. */
  callId: string;
  proxyClient: { role: 'transcription'; version: number };
};

/**
 * What the split transcription pipeline gets for a call. The call agent (apps/call-agent-backend)
 * carries all three and can open none.
 */
export type TranscriptionSession = {
  /** The call key, for the media service's pinned key (`media` row of service_keys). */
  mediaKey: string;
  /** `STT_TARGET`, sealed for the egress proxy and this call. */
  sttTarget: string;
  /** The call's keys, which the encryption service takes back with each caption and transcript. */
  grant: string;
};

export type OpenTranscriptionSessionInput = {
  workspaceId: string;
  /** The call's room name (externalId), as for the `CALL` key. */
  callId: string;
  /** The egress proxy, which has the speech transcribed. */
  proxyClient: { role: 'egress'; version: number };
};

/**
 * A call recording's storage key for one of its two pinned clients: the recorder (egress),
 * which encrypts what it uploads, and the stitch worker, which reads it back. `grant` opens
 * only with that client's pinned key (derived with the proxy lane's server key `keyVersion`).
 */
export type RecordingStorageKey = {
  wrappedKey: string;
  grant: string;
  keyVersion: number;
};

export type SealRecordingStorageKeyInput = {
  workspaceId: string;
  recordingId: string;
  /** `recording` creates the recording's key on its first request; `stitch` only reads it. */
  proxyClient: { role: 'recording' | 'stitch'; version: number };
};

/** LiveKit work that needs our LiveKit API key pair, which only the encryption service opens (a `livekit` SealEventTarget). */
export type LivekitOperation =
  /** A server API call: sealed with its signed token, for the egress gateway to send. Only the methods @xyne/transform livekitToken knows. */
  | { type: 'api'; service: string; method: string; timeoutSecs?: number }
  /** Answers `{ token }`: to join one room. `canPublishSources` as LiveKit names them; absent: all. */
  | { type: 'join-token'; room: string; identity: string; name?: string; metadata?: string; ttlSecs: number; canPublishSources?: string[] }
  /** Answers `{ token }`: for the call agent to register as a worker. */
  | { type: 'agent-token' }
  /** Answers `{ signedBodySha256 }`: the SHA-256 (base64) of the body LiveKit signed this webhook token for; null when LiveKit did not sign it. */
  | { type: 'verify-webhook'; token: string };

/** What to do with an app's signing secret (see services/encryption/appSecret.ts). */
export type AppSecretOperation =
  | { operation: 'sign-webhook' }
  | { operation: 'sign-request'; method: string; host: string; pathWithQuery: string; installedAppId: string; channelId: string; bodyHash: string }
  | { operation: 'sign-token'; appId: string; userId: string }
  | { operation: 'verify-token'; token: string };

export type AppSecretAnswer = { signature?: string; timestamp?: number; token?: string; payload?: unknown };

/** What a LiveKit operation other than `api` answers. */
export type LivekitAnswer = { token?: string; signedBodySha256?: string | null };

/** Where a sealed request goes, and how (see EncryptionProvider.sealEvent). */
/**
 * DLP for the request's text (DLP spec section 11.5). Without it every DLP token in the body goes
 * out as a placeholder. `restore` asks for the real values of the tokens created in the rows of
 * `conversationId`, of the PII types in `piiTypes` (always named; never "all"); the encryption service honours it
 * only for the customer-reply target types.
 */
export type SealEventDlp = { mode: 'restore'; conversationId: string; piiTypes: string[] };

export type SealEventTarget = SealEventTargetKind & { dlp?: SealEventDlp };

type SealEventTargetKind =
  /** An app's bot webhook, signed with the app's signing secret (`X-Xyne-Signature`). */
  | { type: 'webhook'; url: string; signingSecret: string; secretWorkspaceId?: string }
  /** Work with an app's sealed signing secret, answered by the encryption service (answerAppSecret); nothing is sent. */
  | ({ type: 'app-secret'; secret: string; secretWorkspaceId: string } & AppSecretOperation)
  /**
   * Every AI (LLM) call: `baseUrl` + `path` with `apiKey` as the bearer token when given (an org's
   * own LiteLLM credential; for now the backend sends them, later the encryption service holds
   * them and the backend sends neither), else the encryption service's `LITELLM_TARGET`. The
   * egress proxy encrypts every string of the answer for this lane.
   */
  | { type: 'ai-call'; path: string; baseUrl?: string; apiKey?: string; timeoutSecs?: number }
  /** A desk mailbox's Gmail, People or OAuth token call, POST by default; a GET's or a token's answer is encrypted for this lane. */
  | { type: 'gmail'; path: string; authorization?: string; method?: 'GET'; encryptReply?: boolean }
  /** Slack's upload address for one file: the egress proxy sends it the file streamed beside the seal (uploadSlackFile). */
  | { type: 'slack-file'; url: string }
  /**
   * LiveKit work with our LiveKit API key pair, given as KMS ciphertext (base64) that only the encryption
   * service opens. The transformer signs with it (livekitToken, livekitWebhook); the pair is in no seal. An `api`
   * operation is sealed (sealEvent) for `url` (LiveKit's origin), with `body` as its request; any other is answered (answerLivekit).
   */
  | { type: 'livekit'; url: string; apiKey: string; apiSecret: string; operation: LivekitOperation }
  /**
   * Any request the backend makes: its own https URL, method and headers (keys included). The
   * encryption service opens the workspace's sealed values inside the seal; every string of the
   * answer is always encrypted for the lane. https only, never trusted: the egress proxy checks the address and
   * sends it through the outbound proxy's allow-list.
   */
  | {
      type: 'request';
      url: string;
      method?: string;
      /**
       * `Authorization` may be parts (stored values: a sealed token among them), opened inside the
       * seal, or `{ basic }`: built there as `Basic base64(username:password)`, the password sealed.
       * A workflow credential's secret opens only for one of its hosts.
       */
      headers?: Record<
        string,
        string | readonly string[] | { basic: { username: string; password: string } }
      >;
      timeoutSecs?: number;
      /** The answer comes back as one encrypted string, even when it is JSON. */
      replyAsText?: boolean;
      /** `body` is one JSON string, opened and sent as that text (a webhook's raw body). */
      rawBody?: boolean;
      /** A GET whose answer comes back only as a file for storage: Gmail's attachment field, or the whole download. */
      replyFile?: { field: string } | { whole: true };
    }
  /** Graph sendMail / Gmail upload send with the user's token; `body` is the provider message (MIME for Gmail). */
  | { type: 'mail'; provider: 'gmail' | 'graph'; accessToken: string };

/**
 * A canvas whose text the egress proxy puts in place of `{{canvasRef:<nonce>:N}}` in `body`. `content` is
 * the DB blob; the proxy decrypts it with its own grant, the backend never sees the text.
 */
export type CanvasRef = {
  canvasId: string;
  workspaceId: string;
  content: CanvasBlobEnvelope;
  maxChars?: number;
  keep?: 'head' | 'tail';
  encode?: 'json' | 'base64' | 'base64-mime' | 'raw';
  /** `raw`: `content` is the call's raw-summary blob (AAD `canvas-raw/v1|<canvasId>`). */
  aad?: 'content' | 'raw';
};

export type SealEventInput = {
  proxyClient: { role: 'egress'; version: number };
  /** The request body exactly as the target will receive it. */
  body: string;
  /** Whose workspace-DEK values `body` may carry; they are decrypted inside the seal. */
  workspaceId?: string;
  target: SealEventTarget;
  canvasRefs?: CanvasRef[];
  /** required with `canvasRefs`; the proxy fills in only `{{canvasRef:<nonce>:N}}` tokens. */
  canvasRefNonce?: string;
  replyCanvas?: ReplyCanvas;
  /**
   * A call's sealed transcript (`ai-call` only, needs `workspaceId`): the agent's object as
   * stored, base64 (the file container, XEF1, under the call's transcript key, key id
   * `transcript:<callId>`), which the backend cannot open. The encryption service opens it with the call's key
   * and fills it into `body`'s strings at `{{xyne:transcript:<nonce>}}` (formatted lines) and
   * `{{xyne:transcript_numbered:<nonce>}}` (numbered for citations), this `nonce` only, so text
   * a user typed is never taken for a placeholder.
   */
  transcript?: { callId: string; sealed: string; nonce: string };
};

/**
 * call-litellm only: the egress proxy seals the LLM reply under this canvas's key (the
 * grant Enc put in the seal); `/deliver` returns only that `rawSummary` blob. The backend hands it
 * to Enc's compose (`canvasSealedCallSummary`), which composes it through the transformer and seals the canvas.
 */
export type CanvasReplyCompose = { template: 'canvasSealedCallSummary'; inputs: Record<string, unknown> };

export type ReplyCanvas = {
  canvasId: string;
  workspaceId: string;
  compose: CanvasReplyCompose;
};

/** only `text` is sealed (AAD `canvas-marked/v1|<canvasId>|<id>`); stored as-is in `calls.markedItems`. */
export type SealedMarkedItem = {
  type: 'decision' | 'action';
  timestampSeconds: number;
  canvasId: string;
  id: number;
  text: CanvasBlobEnvelope;
};

/**
 * One compose canvas-mode item. `doc`: a y-sweet doc, base64 Yjs v1, as y-sweet returns it (a keyed canvas's
 * letters encrypted). An `update` is encrypted, a change to that `doc`, to push to Y-Sweet.
 */
export type ComposeCanvasItem =
  /** The live doc → its sealed head (a head or a version). */
  | { template: 'canvasSealedYsweetDoc'; inputs: { doc: string } }
  /** Blocks the backend built → their sealed blob; `both`: also the update that replaces the current doc's body. */
  | { template: 'canvasPlainBlockNote'; returnType: 'blob'; inputs: { blocks: unknown[] } }
  | { template: 'canvasPlainBlockNote'; returnType: 'both'; inputs: { blocks: unknown[]; doc: string } }
  /** An SDK write's sealed content → the update that replaces the doc's body with its markdown. */
  | { template: 'canvasSealedMarkdown'; inputs: { content: CanvasBlobEnvelope; doc: string } }
  /** New markdown (a sealed value of the workspace) over the live doc; blocks markdown can't hold are kept. */
  | { template: 'canvasMarkdownEdit'; inputs: { markdown: string; doc: string } }
  /** M1: a plain pinned snapshot `doc` (or `blocks`) as fresh encrypted items, every older item deleted. */
  | { template: 'canvasPlainYsweetDoc'; inputs: { doc: string; blocks?: unknown[] } }
  /** The egress proxy's `rawSummary` blob (AAD `canvas-raw/v1|<canvasId>`) → the summary canvas. */
  | { template: 'canvasSealedCallSummary'; inputs: CanvasReplyCompose['inputs'] & { reply: CanvasBlobEnvelope; doc?: string } };

/** A keyed canvas's content for a Claw reader the backend authorized: the markdown comes back sealed to that Claw key. */
export type CanvasMarkdownForClawInput = {
  workspaceId: string;
  canvasId: string;
  content: CanvasBlobEnvelope;
  proxyClient: { role: 'claw'; version: number };
};

export type ComposeCanvasInput<T extends ComposeCanvasItem = ComposeCanvasItem> = { workspaceId: string; canvasId: string } & T;

/** Sealed blobs carry `contentHash` (over the blocks), but a call summary's. */
export type ComposeCanvasAnswer<T extends ComposeCanvasItem> = T extends { template: 'canvasSealedCallSummary' }
  ? Omit<SealedCanvasReply, 'rawSummary'>
  : T extends { template: 'canvasSealedMarkdown' }
    ? { update: Uint8Array }
    : T extends { template: 'canvasSealedYsweetDoc' } | { returnType: 'blob' }
      ? { content: CanvasBlobEnvelope }
      : { content: CanvasBlobEnvelope; update: Uint8Array };

/** `rawSummary`: the untouched reply, for a bot call's webhook as a `raw` canvasRef. */
export type SealedCanvasReply = {
  content: CanvasBlobEnvelope;
  facts: { mentions: string[] };
  markedItems: SealedMarkedItem[];
  rawSummary: CanvasBlobEnvelope;
  /** The live doc's change to the summary, encrypted (Yjs v1, base64), to push to Y-Sweet. */
  update?: string;
};

/**
 * Whose registered transit key: a workspace login (auth_session_workspace_access.id, the JWT
 * `wsa` claim), or an auth session (the JWT `sid`).
 */
export type TransitKeyOwner =
  | { workspaceAccessId: string }
  // Legacy (token without wsa): remove once every access token carries it.
  | { sessionId: string };

/** Whom a transit operation is for: `authToken` names the auth session whose registered key the encryption service uses. */
export type TransitCaller = {
  /**
   * A pinned client: the ingress or egress proxy (Xyne Apps traffic), the Xyne egress recording
   * a call (`recording` row of service_keys), the transcription agent (`transcription` row of service_keys),
   * the voice agent, Xyne Colleague (`voice-agent` row of service_keys), Claw's data plane for a
   * Claw agent's token that asks (claw/agentApps.ts), or the Vespa encryption gateway as the
   * recipient of index documents (`vespa-gateway` row of service_keys; `transformResponse`, and
   * `transformRequest` with operation vespaGateway.twins for the twins it seals back), or the
   * workflow worker (its sealed writes only: `transformRequest` with the workflow.seal rule).
   * The encryption service then uses its apps server keys and the key pinned for this role and
   * version, and refuses an `authToken` alongside it.
   */
  proxyClient?: { role: 'ingress' | 'egress' | 'recording' | 'transcription' | 'voice-agent' | 'claw' | 'vespa-gateway' | 'workflow'; version: number };
  authToken?: string;
  /**
   * Accept `authToken` past its expiry (signature still checked): a websocket's handshake
   * token, which the socket keeps using after the token's lifetime.
   */
  allowExpiredAuthToken?: boolean;
};

/**
 * Kinds of key the encryption service generates and keeps wrapped (`generateKey`).
 * - `CALL`: a call's E2EE media key; `keyValue` is the call's room name (externalId).
 */
export type GeneratedKeyType = 'CALL';

export type GenerateKeyInput = {
  keyType: GeneratedKeyType;
  /** The workspace whose DEK wraps the key. */
  workspaceId: string;
  /** What the key is for; one key exists per (keyType, keyValue). */
  keyValue: string;
};

/**
 * A generated key as the backend holds it: DEK ciphertext (`ENC:v1|<dekId>|…`), which the
 * backend cannot open. For `CALL` the plaintext is `{"callId","key"}`. Put it in a response
 * as it is; `transformResponse` re-encrypts it to the caller's transit key.
 */
export type WrappedKey = { wrappedKey: string };

/** CanvasContentKey `{"canvasId","key"}` transit-encrypted to the `authToken` session's key; `null`: the canvas has none. */
export type OpenCanvasContentKeyResult = { wrappedKey: string | null };

/** `role`: whose pinned key the grant is sealed to (the ingress proxy, or claw-auth); `version`: the ingress proxy's key version. */
export type GrantCanvasKeyInput = { workspaceId: string; canvasId: string; role: 'ingress' | 'claw-auth'; version?: number };
/** Wrapped to a pinned service's key (the ingress proxy, claw-auth): the backend relays it and cannot open it. */
export type CanvasProxyGrant = { canvasId: string; grant: string; keyVersion: number };

export type OpenCanvasContentKeyInput = {
  workspaceId: string;
  canvasId: string;
  /** Make the key when the canvas has none (CANVAS_CONTENT_ENCRYPTION_ENABLED only). */
  create: boolean;
  /** With `create`: the workspace's org, so Enc can make the workspace canvas DEK when it is missing. */
  orgId?: string;
  authToken: string;
};

/** envelope of a canvas content blob (a version is a copy of one), sealed with CanvasContentKey. */
export type CanvasBlobEnvelope = {
  _enc: 'v1';
  keyVersion?: number;
  data: string;
  stateHash?: string;
  contentHash?: string;
  apply?: 'markdown';
};

/** One chunk of a chunked encrypted file container (`@xyne/shared` file-container). */
export type FileChunk = {
  index: number;
  last: boolean;
  data: Buffer;
};

export type SealFileChunksInput = TransitCaller & {
  /** Workspace whose storage key the file goes under. */
  workspaceId: string;
  /** The file's storage header (base64) from its first call; omitted on the first call. */
  header?: string;
  /**
   * The caller's transit container header (base64) when `chunks` are its transit
   * ciphertext; omitted for plaintext chunks.
   */
  sourceHeader?: string;
  /** Plaintext bytes per chunk, for the first call of a plaintext file. */
  chunkSize?: number;
} & (
  | { chunks: FileChunk[]; sourceValue?: never }
  | {
      /**
       * A whole file as one sealed workspace value (base64 / base64url text, door 4), opened only by the
       * encryption service and cut into `chunkSize` chunks: an inline image of a desk email.
       */
      sourceValue: string;
      chunks?: never;
    }
);

export type OpenFileChunksInput = TransitCaller & {
  workspaceId: string;
  /** The stored file's header (base64). */
  header: string;
  /** The transit header (base64) from the file's first call; omitted on the first call. */
  transitHeader?: string;
  chunks: FileChunk[];
};

/** Re-encrypted chunks, in request order, and the header of the container they belong to. */
export type FileChunksResult = {
  header: string;
  chunks: Buffer[];
};

/** A stored file for `extractFile`: its bytes as stored, its name as the database holds it. */
export type ExtractFileInput = {
  workspaceId: string;
  /** A storage container, or an older object's bytes (decrypted by GCS, or never encrypted). */
  bytes: Buffer;
  /** Workspace-DEK ciphertext or plaintext. */
  fileName: string;
  mimeType: string;
  /**
   * `text`: chunk as plain text (TextStrategy) instead of running the file processor; `canvas`: the bytes are a canvas's
   * Y-Sweet state, chunked as canvases are indexed; `brain-*`: a Brain file's index data (the transformer's
   * packExtract), all its written text in `chunks`.
   */
  profile?: 'text' | 'canvas' | 'brain-thing' | 'brain-event' | 'brain-source' | 'brain-task';
};

/**
 * The file processor's result (`ProcessingResult`) with every chunk, image chunk and the outline
 * encrypted under the workspace's key; `size` is the plaintext's byte length.
 */
export type ExtractFileResult = Omit<ProcessingResult, 'chunks' | 'image_chunks' | 'documentOutline'> & {
  chunks: string[];
  image_chunks?: string[];
  documentOutline?: string;
  size: number;
  /**
   * A `brain-*` profile's index data: `plain` as built (no written text), and where each text is in `chunks`.
   */
  brain?: { plain: Record<string, unknown>; texts: Record<string, number | number[]> };
};

/**
 * A keyed canvas for the search index (`canvas/index-chunks`): the encryption service opens its content with the
 * canvas key and has the transformer chunk the markdown, so neither the indexer nor the Vespa gateway needs the key.
 */
export type CanvasIndexChunksInput = {
  workspaceId: string;
  canvasId: string;
  /** The canvas content as stored, sealed under the canvas key. */
  content: CanvasBlob;
  /** The Vespa gateway's pinned key, which `chunks` are sealed to. */
  proxyClient: { role: 'vespa-gateway'; version: number };
};

/** The same chunks twice: sealed to the Vespa gateway (it hashes and embeds them), and under the canvas key (`chunks_enc`). */
export type CanvasIndexChunksResult = {
  chunks: string[];
  sealedChunks: string[];
};

export type TransformRequestInput<T> = TransitCaller & {
  body: T;
  /**
   * What the request is, for the encryption service to pick the manifest rule: a REST
   * request's `method` + `path` as made, or a Zero mutation's `mutator` name.
   */
  method?: string;
  path?: string;
  /**
   * The API's name (`routeNames` in @xyne/spec, "tickets.update"): the encryption service picks the
   * REQUEST rule by it, so two routes whose paths overlap each get their own.
   */
  operation?: string;
  mutator?: string;
  /** `{ <field>: [<fact names>] }` from the contract's sourceToDerived. */
  contractDerived?: Record<string, string[]>;
  /** Public inputs a fact needs besides the text, by fact name (verifiedIdToken's keys, audience and issuers). */
  extractorParams?: ExtractorParams;
  /** Owner of the row the request writes: the workspace whose DEK its fields go under. */
  entityId?: string;
  entityType?: string;
  /**
   * A Claw call as a user: its `x-xyne-claw-envelope` header, transit ciphertext to the pinned
   * Claw key of `{ jwt, iat, digest }`. Sent with no caller: the provider names the Claw lane
   * (Claw's latest key, which the door names). The fields go under the workspace its JWT names
   * (no `entityId`), and the opened door comes back (ClawDoor).
   */
  door?: string;
};

/** A Claw call's door, opened by the encryption service: only Claw's key makes one that opens. */
export type ClawDoor = {
  /** The user Claw acts as, as Claw sent it (verify it: clawUserTokenClaims). */
  jwt: string;
  /** When Claw made the call (ms since the epoch). */
  iat: number;
  /** base64url sha256 of `METHOD path\nbody` as Claw sent them. */
  digest: string;
  /** The pinned Claw key version: the call's answer is encrypted to it. */
  version: number;
};

export type TransformRequestResult<T> = {
  body: T;
  /** The opened door of a Claw call (TransformRequestInput.door). */
  door?: ClawDoor;
  /**
   * Facts extracted from the plaintext of the contract's source fields, per field, as the
   * contract's `sourceToDerived` asks (`contractDerived`), so the backend acts on them without
   * the plaintext.
   */
  derived?: DerivedFacts;
};

/** One stored value and the facts wanted from it (extractor names). */
export type DeriveFactsItem = { value: string; derive: string[] };

export type DeriveFactsInput = {
  items: DeriveFactsItem[];
  /** Owner of the rows read: workspace-DEK ciphertext in `items` must be under its key. */
  entityId: string;
  entityType: string;
};

/**
 * One value to compose (see COMPOSE_TEMPLATES in @xyne/shared): the template, its inputs with
 * the encrypted ones as they are stored, and the stored value it would replace, if any.
 */
export type ComposeItem = {
  template: string;
  inputs: Record<string, unknown>;
  current?: string | null;
  /** The built value sealed into this call's transcript object (sealedTranscriptDocument only). */
  container?: { kind: 'transcript'; callId: string };
  /**
   * Set for a value built to leave the system: DLP tokens in `inputs` are rewritten before the template runs.
   * A restore names its conversation and its PII types.
   */
  dlp?: { workspaceId: string; mode: 'placeholder' | 'restore'; conversationId?: string; piiTypes?: string[] };
};

/** A call's sealed transcript object as compose built it: the object (base64), its wrapped key, its counts. */
export type ComposedTranscriptContainer = { sealed: string; wrappedKey: string; stats: Record<string, number | null> };

/** Users' notification keywords to match against a message the backend holds only encrypted. */
/** Which of `needles` a stored text contains (automation filters on an email's subject or body). */
export type MatchTextInput = {
  /** Owner of the text's key: its workspace. */
  entityId: string;
  entityType: string;
  /** The text as held (stored ciphertext or plaintext). */
  text: string;
  needles: string[];
  caseSensitive?: boolean;
  /** How a needle matches (TEXT_MATCH_MODES): anywhere by default. */
  mode?: TextMatchMode;
};

export type MatchKeywordsInput = {
  /** Owner of the content's key: the message's workspace. */
  entityId: string;
  entityType: string;
  /** The message content as held (stored ciphertext or plaintext). */
  content: string;
  keywordsByUser: Record<string, string[]>;
};

export type ComposeInput = {
  items: ComposeItem[];
  /** Owner of the value: every encrypted input must be under its key, and the result is encrypted under it. */
  entityId: string;
  entityType: string;
};

/** Per item: the built value encrypted under the entity's key, or `unchanged` when it equals `current`. */
export type ComposeItemResult = (
  | { unchanged: true }
  | { unchanged: false; value: string }
  | { unchanged: false; container: ComposedTranscriptContainer }
) & {
  /** For an item sent with `dlp`: what happened to the DLP tokens in its inputs. */
  dlp?: { restored: number; placeholders: number; degraded: boolean } | null;
};

export type TransitEncryptResult<T> = {
  body: T;
};

// ── DLP (PII tokenization) ──────────────────────────────────────────────────────────────────
// The backend never calls the DLP service: the encryption service is its only caller. These four
// calls hand it stored ciphertext (or text a person typed) and get back ciphertext, counts or
// yes/no. No value and no text of a row comes back readable.

type DlpCounts = Array<{ type: string; count: number }>;

export type DlpTokenizeRowInput = {
  workspaceId: string;
  /** The saved row the text belongs to: every new token names it. */
  origin: {
    entityType: string;
    entityId: string;
    authorType: 'USER' | 'EXTERNAL' | 'SYSTEM' | 'UNKNOWN';
    authorRef: string | null;
    context: { type: 'CONVERSATION' | 'CHANNEL' | 'BOARD' | 'WORKSPACE'; id: string };
  };
  format: 'html' | 'text';
  /** `audit`: detect and count only, nothing is changed. */
  mode: 'audit' | 'enforce';
  /** The row's scanned strings as stored (workspace ciphertext). `key` names one inside a JSON column. */
  fields: Array<{ key: string | null; value: string }>;
  allowEmailDomains: string[];
  /** The country a phone number without a country code is read in: two upper-case letters. */
  defaultCountry: string;
  /** Whether a card number is removed, keeping its last four digits. */
  redactCards: boolean;
  /** Nearby words for the detectors (a form field's name). */
  contextText?: string;
  /** Ask for the text fingerprint of the first field's original value (a form value). */
  fingerprint?: boolean;
};
export type DlpTokenizeRowResult = {
  /** One entry per field, in order; `value` (workspace ciphertext) only when the field changed. */
  fields: Array<{ key: string | null; changed: boolean; value?: string }>;
  found: DlpCounts;
  suspected: DlpCounts;
  redacted: DlpCounts;
  existingTokens: number;
  invalidTokens: number;
  replacedNodes: number;
  fingerprint?: string | null;
  partial?: true;
  /** The DLP service's rule-set version the row was scanned with. */
  ruleVersion: string;
  /** The plain text of a field is over the size limit: nothing was scanned. */
  skipped?: 'too_large';
};

export type DlpRevealInput = {
  workspaceId: string;
  /** The revealing user's own auth token: each value is sealed to that login's session key. */
  authToken: string;
  format: 'html' | 'text';
  /** The row's stored strings (workspace ciphertext). */
  fields: string[];
  tokens: string[];
};
export type DlpRevealResult = {
  results: Array<{ token: string; piiType: string; value: string } | { token: string; error: 'not_present' | 'unknown_token' }>;
};

export type DlpVerifyResult = {
  results: Array<{ token: string; valid: true; piiType: string; origin: { entityType: string; entityId: string } } | { token: string; valid: false }>;
};

export type DlpDetectInput = {
  workspaceId: string;
  /** Plain text a person typed (an access request's reason, a filter value). */
  texts: string[];
  contextText?: string;
  allowEmailDomains: string[];
  defaultCountry: string;
  redactCards: boolean;
};

export interface EncryptionProvider {
  getClientConfig(): Promise<ClientEncryptionConfig>;
  getEncryptedFieldsConfig(): Promise<Record<string, EncryptedFieldConfig>>;
  /**
   * Every manifest tag's REQUEST rules (cached, refreshed in the background). Null where client
   * encryption of APIs is off (and in the public build): no manifest decides, routes run as built.
   */
  getRequestRules(): Promise<RequestRules | null>;
  /** The encryption service's public keys; the client derives its transit keys from them. */
  getTransitServerKeys(): Promise<TransitServerKeys>;
  /** Registration with proof of possession; a key not yet the workspace login's needs an emailed code. */
  registerTransitKey(input: RegisterTransitKeyInput): Promise<RegisterTransitKeyResult>;
  /** The code for a challenge, sealed by the client with the key being verified. */
  verifyTransitKey(input: { authToken: string; challengeId: string; sealedCode: string }): Promise<VerifyTransitKeyResult>;
  /** A new code for a challenge, to the token's address; the old one stops working. */
  resendTransitKeyCode(input: { authToken: string; challengeId: string; device?: TransitKeyDevice }): Promise<ResendTransitKeyCodeResult>;
  /** Drops a challenge whose email could not be delivered. */
  discardTransitKeyChallenge(input: { authToken: string; challengeId: string }): Promise<void>;
  /** The transit public key registered for `owner`; `undefined` when none. */
  transitClientKey(owner: TransitKeyOwner): Promise<string | undefined>;
  /** Forget the transit keys registered for these workspace logins and auth sessions (they were revoked). */
  deleteTransitClientKeys(ids: { workspaceAccessIds: string[] }): Promise<void>;
  encryptBatch(items: EncryptBatchItem[]): Promise<string[]>;
  // Disabled 2026-12-17: the backend no longer decrypts (no callers; enc-rust's batch-decrypt route is disabled too).
  // decryptBatch(values: string[]): Promise<string[]>;
  initializeOrg(orgId: string): Promise<void>;
  provisionEntity(input: ProvisionEntityInput): Promise<void>;
  backfillEntities(items: ProvisionEntityInput[]): Promise<ProvisionEntityResult[]>;
  generateStorageKey(input: GenerateStorageKeyInput): Promise<StorageObjectKey>;
  /** The raw keys in `wrappedKeys`, only when each is under one of `workspaceId`'s storage keys. */
  unwrapStorageKeys(wrappedKeys: string[], workspaceId: string): Promise<Buffer[]>;
  /**
   * A canvas doc's storage key sealed to y-sweet's public key, so y-sweet encrypts the doc
   * itself and the backend relaying it can read neither the key nor the doc. Without
   * `wrappedKey`, a new key under the workspace's storage key; with it, that key, which must
   * belong to the workspace.
   */
  sealYSweetDocKey(input: SealYSweetDocKeyInput): Promise<YSweetDocKey>;
  /**
   * A call's transcript key for the transcription agent: one key per call under the workspace's
   * storage key, created by the agent's first request. The backend relaying `grant` can read
   * neither the key nor the transcript.
   */
  sealCallStorageKey(input: SealCallStorageKeyInput): Promise<CallStorageKey>;
  /** Opens a call for the split transcription pipeline. */
  openTranscriptionSession(input: OpenTranscriptionSessionInput): Promise<TranscriptionSession>;
  /**
   * A call recording's storage key for its recorder or stitch worker: one key per recording
   * under the workspace's storage key, created by the recorder's first request. The backend
   * relaying `grant` can read neither the key nor the recording.
   */
  sealRecordingStorageKey(input: SealRecordingStorageKeyInput): Promise<RecordingStorageKey>;
  /**
   * Chunks of a file into its workspace storage container: plaintext chunks (server-side
   * files), or the caller's transit container chunks (`sourceHeader`), which the encryption
   * service opens itself, so the backend never holds their plaintext.
   */
  sealFileChunks(input: SealFileChunksInput): Promise<FileChunksResult>;
  /** Chunks of a stored file re-encrypted for the caller's transit key. */
  openFileChunksForTransit(input: OpenFileChunksInput): Promise<FileChunksResult>;

  /**
   * A stored file's text for the search index, extracted next to its plaintext: the encryption
   * service opens the file and its name, the transformer extracts the text, and the chunks come
   * back encrypted, so the indexer never reads them.
   */
  extractFile(input: ExtractFileInput): Promise<ExtractFileResult>;

  /** A keyed canvas's search chunks, sealed to the Vespa gateway and under the canvas key (see CanvasIndexChunksInput). */
  canvasIndexChunks(input: CanvasIndexChunksInput): Promise<CanvasIndexChunksResult>;
  /**
   * The manifest for a client, encrypted with its transit key, as a string to send as is.
   * `null` when there is no manifest (404).
   */
  getTransitClientManifest(params: { tag: string } & TransitCaller): Promise<{ clientManifest: string; signature?: string } | null>;
  /**
   * Seal an outbound request for the egress transit proxy's `POST /deliver`: the encryption
   * service decrypts `body`'s workspace-DEK values, resolves `target` (URL, headers, whether the
   * answer comes back encrypted) and encrypts it all to the pinned egress proxy key. Only the
   * proxy can open it, and whoever relays it can't change where it goes or what it says.
   */
  /** `dlp`: what the seal did to DLP tokens in the body, when it found any. */
  sealEvent(input: SealEventInput): Promise<{ sealed: string; dlp?: { restored: number; placeholders: number; degraded: boolean } }>;
  /** A `livekit` target's token or webhook check: answered by the encryption service, nothing is sealed or sent. */
  answerLivekit(input: SealEventInput): Promise<LivekitAnswer>;
  /** A seal-event `app-secret` target's answer. */
  answerAppSecret(input: SealEventInput): Promise<AppSecretAnswer>;
  /**
   * Transit-encrypted fields the rule marks
   * `client: true` come back as workspace-DEK ciphertext (`transform: MASTER_DEK`, ready to
   * store as-is) or plaintext (`transform: NONE`); everything else is returned as sent, so
   * the backend never holds the plaintext of a MASTER_DEK field. `derived` carries the
   * facts extracted from that plaintext, when the rule asks for any.
   */
  transformRequest<T>(input: TransformRequestInput<T>): Promise<TransformRequestResult<T>>;
  /**
   * Facts from values read from the database: each item's value is workspace-DEK ciphertext
   * (decrypted for extraction only, never returned) or, while reads still come back
   * decrypted, plaintext. One `FieldFacts` per item, in order.
   */
  deriveFacts(input: DeriveFactsInput): Promise<FieldFacts[]>;
  /**
   * Values the backend stores but cannot build, because it holds their parts only encrypted:
   * the encryption service decrypts the inputs, builds each template and returns the result
   * encrypted (or `unchanged`). The backend never sees the plaintext. One result per item, in order.
   */
  compose(input: ComposeInput): Promise<ComposeItemResult[]>;
  /**
   * DLP for one saved row: the encryption service opens the row's stored strings, has the DLP
   * service tokenize them, and returns the changed ones sealed again under the workspace key.
   */
  dlpTokenizeRow(input: DlpTokenizeRowInput): Promise<DlpTokenizeRowResult>;
  /** The values of tokens the backend has authorized, each sealed to the revealing login's session key. */
  dlpReveal(input: DlpRevealInput): Promise<DlpRevealResult>;
  /** Whether each token is genuine for the workspace, with its PII type and origin row. Never a value. */
  dlpVerify(input: { workspaceId: string; tokens: string[] }): Promise<DlpVerifyResult>;
  /** Whether each typed text holds personal data: a dry run, nothing is stored. */
  dlpDetect(input: DlpDetectInput): Promise<{ found: boolean[] }>;
  /** Which of each user's keywords the message contains; users with no match are left out. */
  matchKeywords(input: MatchKeywordsInput): Promise<Record<string, string[]>>;
  /** Which of `needles` a stored text contains (`POST /internal/encryption/server/match-text`), in their order. */
  matchText(input: MatchTextInput): Promise<string[]>;
  /**
   * A notification preview (the `notificationPreview` compose template's result) as transit
   * ciphertext for the client of one workspace login.
   */
  notificationPreviewForLogin(workspaceAccessId: string, preview: string): Promise<string>;
  /**
   * A workflow form the browser sealed whole, as transform-request stored it (tagged as a workflow
   * form), split into the form with each string encrypted on its own under the workspace's key;
   * keys, numbers and booleans as they are (`POST /internal/encryption/server/split-workflow-form`).
   * Refused for a value not stored as a workflow form.
   */
  splitWorkflowForm(input: { entityId: string; value: string }): Promise<Record<string, unknown>>;
  /**
   * A workflow credential's secret values sealed with the hosts they may be sent to
   * (`POST /internal/encryption/server/seal-workflow-credential`), each in order. `secrets`: as a
   * user typed them, sealed with any hosts. `values`: sealed before, sealed again with hosts no
   * wider than their own (one already sealed with them comes back as it is); a host a value does
   * not have is refused (403 `ENC_CREDENTIAL_HOSTS_WIDER`), so adding one takes the secret again.
   * Only seal-event opens one, for a request's header to one of those hosts. `hosts` comes back as
   * stored (lowercased, without repeats). Only the backend API may ask, not a worker.
   */
  sealWorkflowCredential(input: {
    entityId: string;
    hosts: readonly string[];
    values?: readonly string[];
    secrets?: readonly string[];
  }): Promise<{ hosts: string[]; values: string[]; secrets: string[] }>;
  /**
   * Storage ciphertext (ENC:v1|<dekId>|…) in `body` comes back as transit ciphertext
   * (ENC:v1|tk-…|…) for the client of `caller`, and plaintext configured fields are
   * transit-encrypted; without a key the body comes back as is when it has nothing to encrypt,
   * else the service answers 400 `TRANSIT_KEY_REQUIRED`;
   * the backend never sees the plaintext.
   */
  /** Re-encrypts `body`'s stored ciphertext to `caller`'s key; only `workspaceId`'s keys (the workspace the answer is for). */
  transformResponse<T>(body: T, caller: TransitCaller, workspaceId: string | undefined): Promise<TransitEncryptResult<T>>;
  /**
   * A random key for `(keyType, keyValue)`, wrapped. Created on the first request and the
   * same for every later one.
   */
  generateKey(input: GenerateKeyInput): Promise<WrappedKey>;
  /**
   * the canvas's CanvasContentKey, transit-encrypted to the browser session of
   * `authToken`. The backend can't open it.
   */
  openCanvasContentKey(input: OpenCanvasContentKeyInput): Promise<OpenCanvasContentKeyResult>;
  /**
   * A `canvas/service-key` grant sealed to a pinned service's key: the ingress proxy's (sent with `canvasRefs` in a
   * reply) or claw-auth's (`/internal/claw-canvas-key`). `null`: the canvas has no key.
   */
  grantCanvasKey(input: GrantCanvasKeyInput): Promise<CanvasProxyGrant | null>;
  /** Enc's compose-batch in canvas mode: all canvas content in and out, never plaintext back. Never makes a key. */
  composeCanvas<T extends ComposeCanvasItem>(input: ComposeCanvasInput<T>): Promise<ComposeCanvasAnswer<T>>;
  /** A keyed canvas's markdown as transit ciphertext for Claw (see CanvasMarkdownForClawInput). */
  canvasMarkdownForClaw(input: CanvasMarkdownForClawInput): Promise<string>;
}
