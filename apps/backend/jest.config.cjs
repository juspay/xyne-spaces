module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.ts', '**/?(*.)+(spec|test).ts'],
  transform: {
    '^.+\\.ts$': 'ts-jest',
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
    '^@/(.*)$': '<rootDir>/src/$1',
    // @xyne/shared ships ESM in dist/, which jest cannot parse. Point at the TS
    // source so ts-jest transforms it.
    '^@xyne/shared/(.*)$': '<rootDir>/../../packages/shared/src/$1',
    '^@xyne/cache$': '<rootDir>/../../packages/cache/src/index.ts',
    '^@xyne/redis-iam$': '<rootDir>/../../packages/redis-iam/src/index.ts',
    '^@xyne/spec$': '<rootDir>/../../packages/spec/src/index.ts',
    '^@xyne/spec/(.*)$': '<rootDir>/../../packages/spec/src/$1',
    '^@xyne/litellm-client$': '<rootDir>/../../packages/litellm-client/src/index.ts',
    '^@xyne/crypto$': '<rootDir>/../../packages/crypto/src/index.ts',
    '^@xyne/crypto/(.*)$': '<rootDir>/../../packages/crypto/src/$1',
    '^@xyne/transform$': '<rootDir>/../../packages/transform/src/index.ts',
    '^@xyne/transform/(.*)$': '<rootDir>/../../packages/transform/src/$1',
  },
};
