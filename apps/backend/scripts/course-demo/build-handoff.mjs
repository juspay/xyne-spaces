#!/usr/bin/env node
/**
 * Builds the course demo seeds as two self-contained files, for running inside deployed pods:
 *
 *   course-demo-spaces-seed.mjs   apps/backend/scripts/course-demo-seed.ts and all its data;
 *                                 imports the backend's compiled code (<backend>/dist/...).
 *   course-demo-claw-seed.mjs     apps/xyne-claw-auth/backend/scripts/course-demo-claw.ts;
 *                                 imports claw-auth's source (<claw-auth>/src/....ts, run by tsx).
 *
 * Both are fed to node on stdin, so a pod needs no shell and no copy of the repo:
 *   node --import tsx --input-type=module - <flags> < course-demo-spaces-seed.mjs
 *
 * Usage (from the repo root):
 *   node apps/backend/scripts/course-demo/build-handoff.mjs --target prod --out <dir>
 *   node apps/backend/scripts/course-demo/build-handoff.mjs --target local --out <dir>
 *
 *   --target prod    the paths in the deployed images: /app (backend), /repo/apps/xyne-claw-auth/backend
 *   --target local   this checkout (apps/backend/dist must be built: pnpm --filter xyne-spaces-backend build)
 */

import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const backendDir = path.join(repo, 'apps/backend');
const clawDir = path.join(repo, 'apps/xyne-claw-auth/backend');

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const target = flag('target');
const out = flag('out');
if (!['prod', 'local'].includes(target ?? '') || !out) {
  console.error('Usage: build-handoff.mjs --target prod|local --out <dir>');
  process.exit(1);
}

const roots =
  target === 'prod'
    ? { backend: '/app', claw: '/repo/apps/xyne-claw-auth/backend' }
    : { backend: backendDir, claw: clawDir };

// esbuild ships with tsx; take the copy tsx resolves.
const requireFromBackend = createRequire(path.join(backendDir, 'package.json'));
const esbuild = createRequire(requireFromBackend.resolve('tsx'))('esbuild');

/** `../src/x/y` from the Spaces seed → `<backend>/dist/x/y.js` (or `.../index.js` for a folder). */
const spacesSrcPlugin = {
  name: 'spaces-src-to-dist',
  setup(build) {
    build.onResolve({ filter: /^(\.\.\/)+src\// }, (a) => {
      const abs = path.resolve(a.resolveDir, a.path);
      const rel = path.relative(path.join(backendDir, 'src'), abs);
      if (rel.startsWith('..')) return null;
      let file;
      if (fs.existsSync(`${abs}.ts`)) file = `${rel}.js`;
      else if (fs.existsSync(path.join(abs, 'index.ts'))) file = path.join(rel, 'index.js');
      else throw new Error(`cannot map ${a.path} (from ${a.importer}) to a compiled file`);
      return { path: path.posix.join(roots.backend, 'dist', file.split(path.sep).join('/')), external: true };
    });
  },
};

/** Workspace packages (tsconfig paths point them at source) load from the image's node_modules, as the app's own code does. */
const workspacePackagesPlugin = {
  name: 'workspace-packages-external',
  setup(build) {
    build.onResolve({ filter: /^@xyne\// }, (a) => ({ path: a.path, external: true }));
  },
};

/** `../src/x.js` from the Claw seed → `<claw-auth>/src/x.ts` (the image runs claw-auth's source with tsx). */
const clawSrcPlugin = {
  name: 'claw-src',
  setup(build) {
    build.onResolve({ filter: /^\.\.\/src\// }, (a) => {
      const abs = path.resolve(a.resolveDir, a.path).replace(/\.js$/, '.ts');
      const rel = path.relative(path.join(clawDir, 'src'), abs);
      if (rel.startsWith('..') || !fs.existsSync(abs)) throw new Error(`cannot map ${a.path} (from ${a.importer})`);
      return { path: path.posix.join(roots.claw, 'src', rel.split(path.sep).join('/')), external: true };
    });
  },
};

let commit = 'unknown';
try {
  commit = execSync('git rev-parse --short HEAD', { cwd: repo }).toString().trim();
} catch {
  // not a git checkout
}

const banner = (what, run) =>
  [
    `// Course demo seed (${what}), bundled from xyne-spaces ${commit} on ${new Date().toISOString()} for ${target}.`,
    `// Run: ${run}`,
    '',
  ].join('\n');

fs.mkdirSync(out, { recursive: true });
const builds = [
  {
    file: 'course-demo-spaces-seed.mjs',
    entry: path.join(backendDir, 'scripts/course-demo-seed.ts'),
    plugin: spacesSrcPlugin,
    tsconfig: path.join(backendDir, 'tsconfig.json'),
    banner: banner('Spaces', 'node --import tsx --input-type=module - --owner <email> --org <orgId> [--check] < this file   (cwd: the backend app)'),
  },
  {
    file: 'course-demo-claw-seed.mjs',
    entry: path.join(clawDir, 'scripts/course-demo-claw.ts'),
    plugin: clawSrcPlugin,
    tsconfig: path.join(clawDir, 'tsconfig.json'),
    banner: banner('Claw', 'node --import tsx/esm --input-type=module - --manifest <saved Spaces output> [--check] < this file   (cwd: claw-auth)'),
  },
];

for (const b of builds) {
  const outfile = path.join(out, b.file);
  await esbuild.build({
    entryPoints: [b.entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
    plugins: [workspacePackagesPlugin, b.plugin],
    tsconfig: b.tsconfig,
    banner: { js: b.banner },
    legalComments: 'none',
    logLevel: 'warning',
  });
  const bytes = fs.readFileSync(outfile);
  const externals = [...new Set([...bytes.toString().matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)].map((m) => m[1]))].sort();
  console.log(`${b.file}  ${(bytes.length / 1024).toFixed(0)} KB  sha256 ${createHash('sha256').update(bytes).digest('hex')}`);
  for (const e of externals) console.log(`    imports ${e}`);
}
