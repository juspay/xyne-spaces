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
    // `@/x.js` (an ESM-style import of x.ts): drop the extension and let jest resolve it.
    '^@/(.*)\\.js$': '<rootDir>/src/$1',
    '^@/(.*)$': '<rootDir>/src/$1',
    // @xyne/shared ships ESM in dist/, which jest cannot parse. Point at the TS
    // source so ts-jest transforms it.
    '^@xyne/shared/(.*)$': '<rootDir>/../../packages/shared/src/$1',
    '^@xyne/cache$': '<rootDir>/../../packages/cache/src/index.ts',
  },
};
