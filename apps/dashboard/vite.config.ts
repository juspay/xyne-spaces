import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { visualizer } from 'rollup-plugin-visualizer';
import packageJson from './package.json';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { createRequire } from 'module';

const pkg = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8'));

// xyne-sheets is bundled from its TS source.
const sheetsPackages = path.resolve(__dirname, '../../sheets/packages');
const sheetsAliases: Record<string, string> = Object.fromEntries(
  readdirSync(sheetsPackages).map(name => [`@xyne-sheets/${name}`, path.join(sheetsPackages, name, 'src')]),
);

const require = createRequire(import.meta.url);
const ortDistDir = path.dirname(
  require.resolve('onnxruntime-web', {
    paths: [path.dirname(require.resolve('@huggingface/transformers'))],
  }),
);

export default defineConfig(({ command, mode }) => {
  // Vite puts .env values on import.meta.env, not process.env, so this file
  // cannot see them without loading explicitly. process.env last so a shell value
  // still wins and existing invocations are unchanged.
  const env: Record<string, string | undefined> = {
    ...loadEnv(mode, process.cwd(), ''),
    ...process.env,
  };

  const devPort = Number(env.VITE_DEV_PORT) || 5173;

  const sharedSrc = path.resolve(__dirname, '../../packages/shared/src');
  // @xyne/shared imports @xyne/spec (enums, schemas) and @xyne/transform/formats/* (stored
  // formats): served from source too.
  const specSrc = path.resolve(__dirname, '../../packages/spec/src');
  const transformSrc = path.resolve(__dirname, '../../packages/transform/src');
  const isDev = command === 'serve';

  return {
    plugins: [
      react(),
      ...(isDev
        ? [
            {
              name: 'xyne-shared-source-specifiers',
              enforce: 'pre' as const,
              resolveId(source: string, importer: string | undefined): string | null {
                if (!importer || !source.startsWith('.') || !source.endsWith('.js')) {
                  return null;
                }
                if (![sharedSrc, specSrc, transformSrc].some(src => importer.startsWith(src))) return null;
                const base = path.resolve(path.dirname(importer), source.slice(0, -3));
                for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
                  if (existsSync(candidate)) return candidate;
                }
                return null;
              },
            },
          ]
        : []),
      {
        name: 'version-file',
        // Emit version.json through Rollup so Vite writes it into the build's outDir itself.
        // The previous approach used writeFileSync('dist/version.json') in closeBundle, which
        // assumed dist/ already existed — that fails on a CLEAN build (fresh CI workspace) with
        // ENOENT, and only "worked" when a prior build left dist/ behind. emitFile has no such
        // assumption and is the environment-safe way to add an asset to the bundle.
        generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: 'version.json',
            source: JSON.stringify({ version: pkg.version }, null, 2),
          });
        },
      },
      viteStaticCopy({
        targets: [
          // PDF.js worker - renamed to .js for nginx compatibility
          {
            src: 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs',
            dest: 'pdfjs',
            rename: 'pdf.worker.min.js',
          },
          // PDF.js WASM files (openjpeg.wasm, qcms_bg.wasm, etc.)
          {
            src: 'node_modules/pdfjs-dist/wasm/*',
            dest: 'pdfjs/wasm',
          },
          {
            src: [
              `${ortDistDir}/ort-wasm-simd-threaded.asyncify.wasm`,
              `${ortDistDir}/ort-wasm-simd-threaded.asyncify.mjs`,
              `${ortDistDir}/ort-wasm-simd-threaded.wasm`,
              `${ortDistDir}/ort-wasm-simd-threaded.mjs`,
            ],
            dest: 'onnx',
          },
          // MediaPipe Wasm runtime for call background effects — self-hosted rather than
          // loaded from a CDN at runtime (works offline/behind strict CSPs). The model
          // itself is small and lives in public/mediapipe/. SIMD build only: every browser
          // we support has Wasm SIMD, and supportsBackgroundEffects() hides the feature otherwise.
          {
            src: 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.*',
            dest: 'mediapipe/wasm',
          },
        ],
      }),
      ...(env.ANALYZE
        ? [
            visualizer({
              filename: env.ANALYZE === 'json' ? 'stats.json' : 'stats.html',
              template: env.ANALYZE === 'json' ? 'raw-data' : 'treemap',
              gzipSize: true,
            }),
          ]
        : []),
    ],
    build: {
      manifest: true,
      reportCompressedSize: false,
      // The desktop call window is its own page with its own small entry, so it
      // loads only the call, not the whole app.
      rollupOptions: {
        input: {
          main: path.resolve(__dirname, 'index.html'),
          callWindow: path.resolve(__dirname, 'newWindow/call.html'),
          // The page LiveKit egress opens to record an end-to-end encrypted call.
          recordingTemplate: path.resolve(__dirname, 'recording/template.html'),
        },
        output: {
          manualChunks(id: string): string | undefined {
            if (
              /\/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom|@tanstack\/react-query)\//.test(
                id,
              )
            ) {
              return 'vendor-react';
            }
            return undefined;
          },
        },
      },
    },
    optimizeDeps: {
      exclude: ['@terrastruct/d2'],
    },
    server: {
      port: devPort,
      host: true,
      allowedHosts: ['dashboard', 'localhost', '.localhost'],
      proxy: {
        // Same-origin proxy so the dashboard can call the claw-auth backend
        // (which sets no CORS headers) during local dev, mirroring
        // xyne-claw-auth/frontend/vite.config.ts.
        '/claw/api/v1': {
        target: env.VITE_CLAW_BACKEND_URL || 'http://localhost:3003',
        changeOrigin: true,
        secure: false,
        },
        ...(env.VITE_ENVIRONMENT === 'test' || env.VITE_DEV_PROXY === 'true'
          ? {
              '/api': {
                target: env.VITE_API_BASE_URL,
                changeOrigin: true,
                secure: false,
                ws: true,
              },
              '/zero': {
                target: env.VITE_ZERO_SERVER || 'http://localhost:4848',
                changeOrigin: true,
                secure: false,
                ws: true,
              },
            }
          : {}),
      },
    },
    preview: {
      port: 5173,
      host: true,
      allowedHosts: ['dashboard', 'localhost', '.localhost'],
      proxy: {
        // Keep the same-origin routes used by browser tests when the test image
        // serves its prebuilt bundle with `vite preview`.
        '/claw/api/v1': {
        target: env.VITE_CLAW_BACKEND_URL || 'http://localhost:3003',
        changeOrigin: true,
        secure: false,
        },
        ...(env.VITE_ENVIRONMENT === 'test'
          ? {
              '/api': {
                target: env.VITE_API_BASE_URL,
                changeOrigin: true,
                secure: false,
                ws: true,
              },
              '/zero': {
                target: env.VITE_ZERO_SERVER,
                changeOrigin: true,
                secure: false,
                ws: true,
              },
            }
          : {}),
      },
    },
    resolve: {
      alias: {
        ...(isDev ? { '@xyne/shared': sharedSrc, '@xyne/spec': specSrc, '@xyne/transform': transformSrc } : {}),
        ...sheetsAliases,
        '@': path.resolve(__dirname, './src'),
        // The shared Claw browser code (packages/xyne-claw-shared/browser) uses this app's zod.
        zod: path.resolve(__dirname, 'node_modules/zod'),
        '@/lib': path.resolve(__dirname, './src/shared/lib'),
        '@/components': path.resolve(__dirname, './src/shared/components'),
        '@/hooks': path.resolve(__dirname, './src/shared/hooks'),
        '@/workflow-ui': path.resolve(__dirname, './src/workflow-ui'),
        // Alias the real package to a private name so the shim can import it
        // without creating a circular dependency.
        'react-router-dom-actual': path.resolve(__dirname, 'node_modules/react-router-dom'),
        // Transparently replace react-router-dom with our workspace-aware shim.
        // All existing `import { useNavigate, Link } from 'react-router-dom'` calls
        // now get workspace-prefixed versions at runtime with zero per-file changes.
        'react-router-dom': path.resolve(__dirname, 'src/lib/react-router-dom-shim.ts'),
      },
      dedupe: [
        'react',
        'react-dom',
        '@rocicorp/zero',
        '@tanstack/react-query',
        '@xstate/react',
        'xstate',
        // the sheets source sits outside this app, so its imports resolve to this app's copies.
        'yjs',
        'y-protocols',
        'fflate',
      ],
    },
    define: {
      // Keys are the literal source tokens Vite replaces; only values come from env.
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV),
      'process.env.VITE_API_URL': JSON.stringify(env.VITE_API_URL),
      'process.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify(env.VITE_GOOGLE_CLIENT_ID),
      __APP_VERSION__: JSON.stringify(packageJson.version),
    },
  };
});
