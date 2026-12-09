module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.ts', '**/?(*.)+(spec|test).ts'],
  transform: {
    // Diagnostics stay on for the app's own sources; the workspace packages the
    // mappers point into (spec/shared/…) compile under their OWN tsconfigs, so
    // their stricter-here findings (e.g. unused locals) must not kill a suite.
    '^.+\\.ts$': ['ts-jest', { diagnostics: { exclude: ['**/packages/**'] } }],
  },
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/index.ts',
    '!src/database/migrations/**',
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  setupFilesAfterEnv: ['<rootDir>/src/test/setup.ts'],
  moduleNameMapper: {
    // The spec package's TS sources use ESM .js-suffixed relative imports;
    // strip the suffix so ts-jest resolves them (required since @xyne/spec).
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '^@/(.*)$': '<rootDir>/src/$1',
    // @xyne/shared ships ESM in dist/, which jest cannot parse. Point at the TS
    // source so ts-jest transforms it.
    '^@xyne/shared/(.*)$': '<rootDir>/../../packages/shared/src/$1',
    '^@xyne/shared$': '<rootDir>/../../packages/shared/src/index.ts',
    '^@xyne/cache$': '<rootDir>/../../packages/cache/src/index.ts',
    '^@xyne/spec$': '<rootDir>/../../packages/spec/src/index.ts',
    '^@xyne/spec/(.*)$': '<rootDir>/../../packages/spec/src/$1',
    '^@xyne/litellm-client$': '<rootDir>/../../packages/litellm-client/src/index.ts',
    '^@xyne/transform$': '<rootDir>/../../packages/transform/src/index.ts',
    '^@xyne/transform/(.*)$': '<rootDir>/../../packages/transform/src/$1',
  },
};
