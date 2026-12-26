/** The part of a value a path like "skills.skill.content" names: arrays on the way (and at the end) are walked whole. */
function mapAt(value: unknown, path: readonly string[], fn: (v: unknown) => unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => mapAt(v, path, fn));
  const [key, ...rest] = path;
  if (key === undefined) return fn(value);
  if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return value;
  return { ...value, [key]: mapAt((value as Record<string, unknown>)[key], rest, fn) };
}

/**
 * A copy of `value` with the fields `paths` name replaced by what `open` answers for them, asked for
 * once. Every other field stays exactly as it came.
 */
export async function openFields<T>(value: T, paths: readonly string[], open: (found: unknown[]) => Promise<unknown[]>): Promise<T> {
  const found: unknown[] = [];
  for (const p of paths) mapAt(value, p.split("."), (v) => (found.push(v), v));
  if (found.length === 0) return value;
  const opened = await open(found);
  let i = 0;
  return paths.reduce<unknown>((out, p) => mapAt(out, p.split("."), () => opened[i++]), value) as T;
}
