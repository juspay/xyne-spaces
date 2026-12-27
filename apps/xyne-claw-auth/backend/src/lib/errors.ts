export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** An error's name and code only, for a log line about a file. */
export function errKind(err: unknown): string {
  const { name, code: own, cause } = (err ?? {}) as { name?: unknown; code?: unknown; cause?: { code?: unknown } };
  const code = own ?? cause?.code;
  const kind = typeof name === "string" && name ? name : typeof err;
  return typeof code === "string" || typeof code === "number" ? `${kind} (${code})` : kind;
}
