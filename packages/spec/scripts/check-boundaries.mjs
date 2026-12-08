// Keeps this package independent: every bare import in src/ must be one of its own dependencies
// (or a node: builtin), and every relative import must stay inside src/. Runs before each build.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const allowed = new Set(Object.keys(pkg.dependencies ?? {}));
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : [],
  );
const packageOf = (spec) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');

const problems = [];
for (const file of walk(src)) {
  const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  // Import / export statements (a multi-line one ends in `} from '...'`) and dynamic import().
  const statements = /^\s*(?:import|export|\})[^'"\n]*?(?:\bfrom\s+|^\s*import\s+)['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm;
  for (const m of text.matchAll(statements)) {
    const spec = m[1] ?? m[2];
    const where = path.relative(root, file);
    if (spec.startsWith('./') || spec.startsWith('../')) {
      if (!path.resolve(path.dirname(file), spec).startsWith(src + path.sep)) problems.push(`${where}: '${spec}' leaves src/`);
    } else if (!spec.startsWith('node:') && !allowed.has(packageOf(spec))) {
      problems.push(`${where}: '${spec}' is not a dependency of ${pkg.name}`);
    }
  }
}
if (problems.length > 0) {
  console.error(`${pkg.name} must stay independent (see README.md):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
