// Direct GCS access goes through the storage abstraction.
const GCS_IMPORT_PATHS = [
  {
    name: '@/services/gcsService',
    message: 'Use getStorageService() from @/services/storage instead of direct GCS access.',
  },
  {
    name: '../services/gcsService',
    message: 'Use getStorageService() from @/services/storage instead of direct GCS access.',
  },
  {
    name: './gcsService',
    message: 'Use getStorageService() from @/services/storage instead of direct GCS access.',
  },
  {
    name: '@/services/gcsServiceFactory',
    message: 'Use getStorageService() from @/services/storage instead of GCSServiceFactory.',
  },
  {
    name: '../services/gcsServiceFactory',
    message: 'Use getStorageService() from @/services/storage instead of GCSServiceFactory.',
  },
  {
    name: './gcsServiceFactory',
    message: 'Use getStorageService() from @/services/storage instead of GCSServiceFactory.',
  },
  // Storage clients made outside storageServiceFactory skip SafeStorageService, so the
  // files they write are not encrypted.
  {
    name: '@google-cloud/storage',
    message: 'Use getStorageService() from @/services/storage: it encrypts every file written.',
  },
  {
    name: '@xyne/storage',
    importNames: ['createStorageService', 'GCSService', 'GCSAdapter', 'S3StorageService', 'AzureBlobStorageService'],
    message: 'Use getStorageService() from @/services/storage: it encrypts every file written.',
  },
];
const GCS_IMPORT_PATTERNS = [
  {
    group: ['**/gcsService', '**/gcsService.js'],
    message: 'Use getStorageService() from @/services/storage instead of direct GCS access.',
  },
  {
    group: ['**/gcsServiceFactory', '**/gcsServiceFactory.js'],
    message: 'Use getStorageService() from @/services/storage instead of GCSServiceFactory.',
  },
];

// reveal() is private to @xyne/spec (core/unreadable-string.ts); a value is opened only through its five
// doors, and scripts/validate-unreadable-boundaries.sh fixes which files may use each. This ban stays
// so an old import, or the unreadable-string module imported directly, still fails here.
const REVEAL_MESSAGE =
  'reveal() reads an unreadable value. Decide on derived facts (tx.read / the mutator facts) and write it through tx.mutate instead.';
const REVEAL_IMPORT_PATHS = [
  { name: '@xyne/spec', importNames: ['reveal'], message: REVEAL_MESSAGE },
  { name: '@xyne/shared', importNames: ['reveal'], message: REVEAL_MESSAGE },
];
const REVEAL_IMPORT_PATTERNS = [
  {
    group: ['**/spec/src/core/unreadable-string', '**/spec/src/core/unreadable-string.js', '**/spec/src/unreadable-string', '**/spec/src/unreadable-string.js', '**/spec/unreadable-string', '**/spec/unreadable-string.js', '**/enc-contracts/unreadable-string', '**/enc-contracts/unreadable-string.js'],
    message: REVEAL_MESSAGE,
  },
];

// @xyne/transform runs on plaintext. The backend reaches it only through services/encryption
// (facts.ts, sealedBuilder.ts: in-process when client encryption is off) and the /internal/content
// routes the encryption service calls (api/internal/s2s.controller.ts). See the overrides.
const TRANSFORM_MESSAGE =
  'Extraction and compose go through services/encryption (facts.ts / sealedBuilder.ts), which picks the encryption service or @xyne/transform.';
const TRANSFORM_IMPORT_PATHS = [
  { name: '@xyne/transform', importNames: ['runExtractors', 'runComposeTemplate', 'deriveFactsFromPlaintext'], message: TRANSFORM_MESSAGE },
];

// Outside src/database, rows and clients are typed by src/database/db.ts: Prisma's own types say
// `string` for the sealed columns, which `db` returns as UnreadableString.
const SEALED_MODELS = [
  'Call', 'Canvas', 'CanvasComment', 'CanvasCommentThread', 'Channel', 'ChannelUserStatus', 'COE',
  'Collection', 'Conversation', 'Dashboard', 'DynamicDashboard', 'DelayedMessage', 'DraftMessage', 'EmailChannelPreference',
  'EmailDraft', 'EmailSignature', 'Impact', 'Link', 'Message', 'MessageArtifact', 'MessageAttachment',
  'RCA', 'Recap', 'Role', 'ScheduledMessage', 'SdlcTrack', 'SubTicket', 'SurfaceNudge', 'Ticket', 'TicketDescription', 'User',
  'UserPresence', 'Workspace',
];
const DB_TYPES_MESSAGE =
  'Use the types in @/database/db (Db, DbTx, DbMessage, DbTicket<{ include: ... }>, ...): Prisma\'s own types say string where db returns an UnreadableString.';
const DB_TYPE_IMPORT_PATHS = [{ name: '@prisma/client', importNames: ['PrismaClient', ...SEALED_MODELS], message: DB_TYPES_MESSAGE }];
// A Postgres driver reads tables around the unreadable layer (sealed columns would come back as
// plain strings). Only Zero's own connection and the dashboard connectors (customer data sources,
// not our tables) use one.
const PG_DRIVER_IMPORT_PATHS = [
  { name: 'pg', message: 'Read our tables through db (src/database/client.ts): sealed columns come back as UnreadableString there.' },
  { name: 'postgres', message: 'Read our tables through db (src/database/client.ts): sealed columns come back as UnreadableString there.' },
];
const DB_TYPE_SYNTAX = [
  { selector: "TSQualifiedName[left.name='Prisma'][right.name='TransactionClient']", message: DB_TYPES_MESSAGE },
  {
    selector: `TSQualifiedName[left.name='Prisma'][right.name=/^(${SEALED_MODELS.join('|')})GetPayload$/]`,
    message: DB_TYPES_MESSAGE,
  },
];

// Outbound HTTP goes through utils/ssrfGuard (safeWebhookFetch, safeProviderFetch): it checks the
// destination and routes through the egress proxy. Raw clients skip both.
const { RAW_FETCH_GLOBAL_FILES, RAW_FETCH_IMPORT_FILES } = require('./eslint-raw-fetch-baseline.cjs');
const RAW_FETCH_MESSAGE = 'Use @/utils/ssrfGuard (safeWebhookFetch / safeProviderFetch) for a URL from a user, an org setting or a provider, or @/utils/outboundHttp (internalFetch / hostFetch, internalAxios / hostAxios) for a destination fixed in code or config.';
const RAW_FETCH_IMPORT_PATHS = [
  { name: 'node-fetch', message: RAW_FETCH_MESSAGE },
  // axios's request functions; its types and isAxiosError / AxiosError stay allowed.
  { name: 'axios', importNames: ['default', 'Axios', 'create', 'request', 'get', 'post', 'put', 'patch', 'delete', 'head', 'options'], message: RAW_FETCH_MESSAGE },
  // undici's own fetch/request is the same raw client under another name (a local binding, so
  // no-restricted-globals does not see it). Agent/ProxyAgent stay allowed.
  { name: 'undici', importNames: ['fetch', 'request', 'stream', 'pipeline'], message: RAW_FETCH_MESSAGE },
];

module.exports = {
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2020,
    sourceType: 'module',
    project: './tsconfig.json',
  },
  plugins: [
    '@typescript-eslint',
    'local-rules',
  ],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'prettier',
  ],
  rules: {
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    '@typescript-eslint/explicit-function-return-type': 'off',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    '@typescript-eslint/no-explicit-any': 'off',
    '@typescript-eslint/no-non-null-assertion': 'off',
    '@typescript-eslint/no-namespace': 'off',
    '@typescript-eslint/ban-types': 'off',
    'prefer-const': 'error',
    'no-var': 'error',
    'no-case-declarations': 'off',
    'no-console': 'error',
    'no-restricted-imports': ['error', {
      paths: [...GCS_IMPORT_PATHS, ...REVEAL_IMPORT_PATHS, ...TRANSFORM_IMPORT_PATHS, ...DB_TYPE_IMPORT_PATHS, ...PG_DRIVER_IMPORT_PATHS, ...RAW_FETCH_IMPORT_PATHS],
      patterns: [...GCS_IMPORT_PATTERNS, ...REVEAL_IMPORT_PATTERNS],
    }],
    'no-restricted-globals': ['error', { name: 'fetch', message: RAW_FETCH_MESSAGE }],
    'no-restricted-syntax': ['error', ...DB_TYPE_SYNTAX],
    // An UnreadableString is never turned into text: it throws at run time (see the rule).
    'local-rules/no-unreadable-as-text': 'error',
    'local-rules/no-rocicorp-define-query': 'error',
    'local-rules/require-is-deleted-filter': 'error',
    'local-rules/form-entity-values-through-repository': ['error', {
      allowedFiles: [
        'src/database/repositories/formEntityValueRepository.ts',
        'src/zero/formsMutatorHelpers.ts',
        // Checks the parent row exists for the items table's own access rule.
        'src/database/acl/tables/form-entity-value-items-acl.ts',
      ],
    }],
  },
  env: {
    node: true,
    es6: true,
    jest: true,
  },
  overrides: [
    {
      // Raw fetch calls from before the ban (eslint-raw-fetch-baseline.cjs).
      files: RAW_FETCH_GLOBAL_FILES,
      rules: {
        'no-restricted-globals': 'off',
      },
    },
    {
      files: RAW_FETCH_IMPORT_FILES,
      rules: {
        'no-restricted-imports': ['error', {
          paths: [...GCS_IMPORT_PATHS, ...REVEAL_IMPORT_PATHS, ...TRANSFORM_IMPORT_PATHS, ...DB_TYPE_IMPORT_PATHS, ...PG_DRIVER_IMPORT_PATHS],
          patterns: [...GCS_IMPORT_PATTERNS, ...REVEAL_IMPORT_PATTERNS],
        }],
      },
    },
    {
      // These files are the storage abstraction internals — they need direct GCS access
      files: [
        'src/services/gcsService.ts',
        'src/services/gcsServiceFactory.ts',
        'src/services/storage/gcsAdapter.ts',
        'src/services/storage/storageServiceFactory.ts',
      ],
      rules: {
        'no-restricted-imports': ['error', { paths: RAW_FETCH_IMPORT_PATHS }],
      },
    },
    {
      // The doors to @xyne/transform: services/encryption (they open values at the @xyne/spec doors)...
      files: ['src/services/encryption/sealedBuilder.ts', 'src/services/encryption/facts.ts'],
      rules: {
        'no-restricted-imports': ['error', { paths: [...GCS_IMPORT_PATHS, ...REVEAL_IMPORT_PATHS, ...DB_TYPE_IMPORT_PATHS, ...RAW_FETCH_IMPORT_PATHS], patterns: [...GCS_IMPORT_PATTERNS, ...REVEAL_IMPORT_PATTERNS] }],
      },
    },
    {
      // ...and the /internal/content routes the encryption service calls with plaintext.
      files: ['src/api/internal/s2s.controller.ts'],
      rules: {
        'no-restricted-imports': ['error', { paths: [...GCS_IMPORT_PATHS, ...REVEAL_IMPORT_PATHS, ...DB_TYPE_IMPORT_PATHS, ...PG_DRIVER_IMPORT_PATHS, ...RAW_FETCH_IMPORT_PATHS], patterns: [...GCS_IMPORT_PATTERNS, ...REVEAL_IMPORT_PATTERNS] }],
      },
    },
    {
      // The database layer itself builds the clients and the db types from Prisma's own; test setup
      // makes its own client.
      files: ['src/database/**/*.ts', 'src/test/**/*.ts'],
      rules: {
        'no-restricted-imports': ['error', { paths: [...GCS_IMPORT_PATHS, ...REVEAL_IMPORT_PATHS, ...TRANSFORM_IMPORT_PATHS, ...RAW_FETCH_IMPORT_PATHS], patterns: [...GCS_IMPORT_PATTERNS, ...REVEAL_IMPORT_PATTERNS] }],
        'no-restricted-syntax': 'off',
      },
    },
    {
      // Zero's own upstream connection, and the dynamic-dashboard connectors (customer databases).
      files: ['src/zero/server.ts', 'src/services/dynamicDashboard/dataSource/connectors/**/*.ts'],
      rules: {
        'no-restricted-imports': ['error', { paths: [...GCS_IMPORT_PATHS, ...REVEAL_IMPORT_PATHS, ...TRANSFORM_IMPORT_PATHS, ...DB_TYPE_IMPORT_PATHS, ...RAW_FETCH_IMPORT_PATHS], patterns: [...GCS_IMPORT_PATTERNS, ...REVEAL_IMPORT_PATTERNS] }],
      },
    },
  ],
  ignorePatterns: ['**/*.test.ts', '**/*.spec.ts', 'dist/**', 'node_modules/**'],
};
