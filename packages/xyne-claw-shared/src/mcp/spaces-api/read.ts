/**
 * GETs to Spaces' typed Claw read routes (/api/<area>/claw/...), for the files beside this one.
 * spacesFetch sends them through the Claw user door when the run carries the user's token.
 */
import { SpacesApiError, spacesFetch, type SpacesAuthContext } from "../xyne-spaces-client.js";

export type QueryValue = string | number | boolean | Date | readonly string[] | undefined;

/** `?a=1&b=x,y` from the set values: lists comma-joined, dates ISO; undefined, "" and empty lists left out. */
export function queryString(params: Record<string, QueryValue>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) continue;
    qs.set(key, Array.isArray(value) ? value.join(",") : value instanceof Date ? value.toISOString() : String(value));
  }
  const query = qs.toString();
  return query ? `?${query}` : "";
}

/** GET a read route. Never retried without `/claw`: no session route answers these in the same shape. */
export async function clawGet<T>(path: string, auth?: SpacesAuthContext): Promise<T> {
  return (await spacesFetch(path, undefined, auth, { sessionFallback: false })) as T;
}

/** The answer, or null for a 404 (not there, deleted, or not readable by the caller). */
export async function orNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (e) {
    if (e instanceof SpacesApiError && e.status === 404) return null;
    throw e;
  }
}

/** `values` without duplicates or blanks, in chunks of `size` (id lists ride in the URL). */
export function chunks(values: Iterable<string>, size: number): string[][] {
  const unique = [...new Set([...values].filter(Boolean))];
  const out: string[][] = [];
  for (let i = 0; i < unique.length; i += size) out.push(unique.slice(i, i + size));
  return out;
}

/** GETs `path` with `name=<chunk>` for every chunk of `ids`, and joins the `key` lists of the answers. */
export async function byIdChunks<T>(
  path: string,
  name: string,
  ids: Iterable<string>,
  size: number,
  key: string,
  auth?: SpacesAuthContext,
): Promise<T[]> {
  const answers = await Promise.all(
    chunks(ids, size).map((part) => clawGet<Record<string, T[]>>(`${path}${queryString({ [name]: part })}`, auth)),
  );
  return answers.flatMap((answer) => answer[key] ?? []);
}
