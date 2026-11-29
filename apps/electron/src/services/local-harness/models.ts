import { readdir, readFile, stat } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';
import log from 'electron-log/main';
import { LOCAL_HARNESS_MAX_MODELS, type LocalHarnessModel, type LocalHarnessProvider } from './contract';

// Each CLI caches the model list its account may use: Claude Code under
// ~/.claude/cache/model-catalog, Codex in ~/.codex/models_cache.json. Reading those
// files gives the same list the CLI's own /model picker shows, without a network call.

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;

function clean(models: LocalHarnessModel[]): LocalHarnessModel[] {
  const seen = new Set<string>();
  return models
    .filter((m) => MODEL_ID.test(m.id) && m.name.length > 0 && !seen.has(m.id) && seen.add(m.id))
    .map((m) => ({
      ...m,
      name: m.name.slice(0, 120),
      ...(m.description ? { description: m.description.slice(0, 300) } : {}),
    }))
    .slice(0, LOCAL_HARNESS_MAX_MODELS);
}

function parseVersion(v: string): number[] | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(v);
  return match ? match.slice(1, 4).map(Number) : null;
}

function versionAtLeast(installed: number[] | null, min: unknown): boolean {
  if (typeof min !== 'string' || !installed) return true;
  const need = parseVersion(min);
  if (!need) return true;
  for (let i = 0; i < 3; i++) {
    if (installed[i] !== need[i]) return (installed[i] ?? 0) > (need[i] ?? 0);
  }
  return true;
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

async function claudeModels(version: string): Promise<LocalHarnessModel[]> {
  const dir = join(homedir(), '.claude', 'cache', 'model-catalog');
  const files = (await readdir(dir)).filter((f) => f.endsWith('-cc.json'));
  // One catalog per signed-in account; the newest is the current login.
  const dated = await Promise.all(
    files.map(async (f) => ({ path: join(dir, f), mtime: (await stat(join(dir, f))).mtimeMs })),
  );
  const newest = dated.sort((a, b) => b.mtime - a.mtime)[0];
  if (!newest) return [];
  const json = (await readJson(newest.path)) as { catalog?: { config?: { models?: unknown } } };
  const raw = json.catalog?.config?.models;
  if (!Array.isArray(raw)) return [];
  const installed = parseVersion(version);
  const models: LocalHarnessModel[] = [];
  for (const entry of raw as Array<Record<string, unknown>>) {
    const id = str(entry['id']);
    const name = str(entry['name']);
    if (!id || !name || !versionAtLeast(installed, entry['min_claude_code_version'])) continue;
    // The catalog's "overflow" section is Claude Code's older models; only the current ones are offered.
    if (entry['section'] === 'overflow') continue;
    const description = str(entry['description']);
    models.push({ id, name, ...(description ? { description } : {}) });
  }
  return models;
}

async function codexModels(): Promise<LocalHarnessModel[]> {
  const json = (await readJson(join(homedir(), '.codex', 'models_cache.json'))) as { models?: unknown };
  if (!Array.isArray(json.models)) return [];
  return (json.models as Array<Record<string, unknown>>)
    .filter((m) => m['visibility'] === 'list')
    .sort((a, b) => (Number(a['priority']) || 0) - (Number(b['priority']) || 0))
    .flatMap((m) => {
      const id = str(m['slug']);
      if (!id) return [];
      const description = str(m['description']);
      return [{ id, name: str(m['display_name']) ?? id, ...(description ? { description } : {}) }];
    });
}

/** The models a CLI lists for its account, or undefined when its cache can't be read. */
export async function discoverModels(
  provider: LocalHarnessProvider,
  version: string,
): Promise<LocalHarnessModel[] | undefined> {
  try {
    const models = clean(provider === 'claude-code' ? await claudeModels(version) : await codexModels());
    return models.length > 0 ? models : undefined;
  } catch (err) {
    log.info(`[LocalHarness] no model cache for ${provider}: ${(err as Error).message}`);
    return undefined;
  }
}
