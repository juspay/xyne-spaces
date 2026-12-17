/**
 * Builds the sheets calculation engine (sheets/crates/engine) to WebAssembly in
 * sheets/packages/engine-wasm/pkg/. Without Rust it warns and the app uses the TS engine.
 * The Docker image builds the engine in its own stage.
 */
import { spawnSync } from 'child_process';
import { copyFileSync, mkdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const sheets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../sheets');
const crate = path.join(sheets, 'crates/engine');
const target = 'wasm32-unknown-unknown';

const { status, error } = spawnSync(
  'cargo',
  ['build', '--release', '--target', target, '--manifest-path', path.join(crate, 'Cargo.toml')],
  { stdio: 'inherit' },
);
if (error || status !== 0) {
  console.warn(
    `[sheets] wasm engine not built, so sheets use the TS engine. Install Rust and run \`rustup target add ${target}\`.`,
  );
} else {
  const pkg = path.join(sheets, 'packages/engine-wasm/pkg');
  mkdirSync(pkg, { recursive: true });
  copyFileSync(
    path.join(crate, `target/${target}/release/xyne_sheets_engine.wasm`),
    path.join(pkg, 'xyne_sheets_engine.wasm'),
  );
}
