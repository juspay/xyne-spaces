import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Unit tests only; the Playwright suite in apps/demo/e2e runs with `npm run e2e`.
  test: { include: ['packages/*/test/**/*.test.ts', 'test/**/*.test.ts'] },
})
