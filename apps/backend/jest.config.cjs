module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.ts', '**/?(*.)+(spec|test).ts'],
  transform: {
    // The workspace packages' TS sources are compiled with the backend's tsconfig here, whose
    // stricter rules (noUnusedLocals) they don't follow; their own builds check them.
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
    // ESM-style relative imports (`./contract/x.js`) in the workspace packages' TS sources.
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '^@/(.*)$': '<rootDir>/src/$1',
    // @xyne/shared ships ESM in dist/, which jest cannot parse. Point at the TS
    // source so ts-jest transforms it.
    '^@xyne/shared/(.*)$': '<rootDir>/../../packages/shared/src/$1',
    '^@xyne/cache$': '<rootDir>/../../packages/cache/src/index.ts',
    '^@xyne/spec$': '<rootDir>/../../packages/spec/src/index.ts',
    '^@xyne/spec/(.*)$': '<rootDir>/../../packages/spec/src/$1',
    '^@xyne/litellm-client$': '<rootDir>/../../packages/litellm-client/src/index.ts',
    '^@xyne/transform$': '<rootDir>/../../packages/transform/src/index.ts',
    '^@xyne/transform/(.*)$': '<rootDir>/../../packages/transform/src/$1',
  },
};
