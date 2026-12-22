import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Unit tests only — pure logic modules that need no DOM. The dashboard's vite.config.ts
// pulls in the full plugin chain (onnxruntime copy, model fetch), which a unit run does
// not need, so the test config is deliberately standalone.
export default defineConfig({
  // Vite defines the build-time app version; the click tracker (imported by ui/Select) reads it.
  define: { __APP_VERSION__: JSON.stringify('test') },
  // The same `@` alias vite.config.ts has, for files that import `@/utils/...`.
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    globals: false,
  },
});
