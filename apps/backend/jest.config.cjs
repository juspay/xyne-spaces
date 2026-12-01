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
    // Shared source imports siblings as './x.js' (ESM); resolve them to the .ts files.
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
};
