/**
 * Copies packages a bundle leaves out, with what they depend on, from a pnpm install to an image tree:
 *   node copy-packages.mjs <service folder> <repo root in the tree> <package>...
 * The links between them stay as pnpm made them. typescript, an optional peer of Prisma's, is left out.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";

const [service, out, ...names] = process.argv.slice(2);
const repo = process.cwd();
const copy = (from) => cpSync(from, path.join(out, path.relative(repo, from)), { recursive: true, verbatimSymlinks: true, filter: (f) => path.basename(f) !== "typescript" });

/** The package folders and links in a node_modules folder. */
const packagesIn = (dir) =>
  readdirSync(dir).filter((n) => !n.startsWith(".") && n !== "typescript").flatMap((n) => (n.startsWith("@") ? readdirSync(path.join(dir, n)).map((m) => `${n}/${m}`) : [n])).map((n) => path.join(dir, n));

const seen = new Set();
function add(link) {
  const real = realpathSync(link);
  const store = /^.*\/node_modules\/\.pnpm\/[^/]+/.exec(real)?.[0];
  if (!store) throw new Error(`${link} is not in pnpm's store`);
  if (seen.has(store)) return;
  seen.add(store);
  copy(store);
  for (const dep of packagesIn(path.join(store, "node_modules"))) if (existsSync(dep)) add(dep);
}

const modules = path.join(repo, service, "node_modules");
for (const name of names) {
  add(path.join(modules, name));
  mkdirSync(path.join(out, service, "node_modules", path.dirname(name)), { recursive: true });
  copy(path.join(modules, name));
  const bin = path.join(modules, ".bin", name);
  if (existsSync(bin)) copy(bin);
}
