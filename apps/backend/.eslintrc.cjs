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

// reveal() reads an UnreadableString. Only the files allowed below may import it (see overrides):
// everywhere else an unreadable value is carried, written through tx.mutate, or decided on facts.
const REVEAL_MESSAGE =
  'reveal() reads an unreadable value. Decide on derived facts (tx.read / the mutator facts) and write it through tx.mutate instead.';
const REVEAL_IMPORT_PATHS = [{ name: '@xyne/shared', importNames: ['reveal'], message: REVEAL_MESSAGE }];
const REVEAL_IMPORT_PATTERNS = [{ group: ['**/enc-contracts/unreadable-string', '**/enc-contracts/unreadable-string.js'], message: REVEAL_MESSAGE }];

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
      paths: [...GCS_IMPORT_PATHS, ...REVEAL_IMPORT_PATHS, ...DB_TYPE_IMPORT_PATHS, ...PG_DRIVER_IMPORT_PATHS],
      patterns: [...GCS_IMPORT_PATTERNS, ...REVEAL_IMPORT_PATTERNS],
    }],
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
      // These files are the storage abstraction internals — they need direct GCS access
      files: [
        'src/services/gcsService.ts',
        'src/services/gcsServiceFactory.ts',
        'src/services/storage/gcsAdapter.ts',
        'src/services/storage/storageServiceFactory.ts',
      ],
      rules: {
        'no-restricted-imports': 'off',
      },
    },
    {
      // The files allowed to reveal an UnreadableString: the Zero transaction wrapper, which
      // unwraps right before the database write; compose, which sends stored values to the
      // encryption service as they are held; and the response boundary, which opens only the
      // answer fields the contract marks unreadableString(), right before the answer is sent; and
      // the socket exit (openForSocket), for an ephemeral bot message right before it is published;
      // the egress exit (a request to another service, sealed by the gateway when it is on); and the
      // search index (the Vespa encryption gateway needs the text).
      // scripts/validate-unreadable-boundaries.sh holds the same list.
      files: ['src/zero/unreadableTransaction.ts', 'src/services/encryption/compose.ts', 'src/framework/unreadableResponse.ts', 'src/services/websocketService.ts', 'src/services/encryption/egress.ts', 'src/vespa/indexText.ts'],
      rules: {
        'no-restricted-imports': ['error', { paths: [...GCS_IMPORT_PATHS, ...DB_TYPE_IMPORT_PATHS], patterns: GCS_IMPORT_PATTERNS }],
      },
    },
    {
      // The database layer itself builds the clients and the db types from Prisma's own; test setup
      // makes its own client.
      files: ['src/database/**/*.ts', 'src/test/**/*.ts'],
      rules: {
        'no-restricted-imports': ['error', { paths: [...GCS_IMPORT_PATHS, ...REVEAL_IMPORT_PATHS], patterns: [...GCS_IMPORT_PATTERNS, ...REVEAL_IMPORT_PATTERNS] }],
        'no-restricted-syntax': 'off',
      },
    },
    {
      // Zero's own upstream connection, and the dynamic-dashboard connectors (customer databases).
      files: ['src/zero/server.ts', 'src/services/dynamicDashboard/dataSource/connectors/**/*.ts'],
      rules: {
        'no-restricted-imports': ['error', { paths: [...GCS_IMPORT_PATHS, ...REVEAL_IMPORT_PATHS, ...DB_TYPE_IMPORT_PATHS], patterns: [...GCS_IMPORT_PATTERNS, ...REVEAL_IMPORT_PATTERNS] }],
      },
    },
  ],
  ignorePatterns: ['**/*.test.ts', '**/*.spec.ts', 'dist/**', 'node_modules/**'],
};
