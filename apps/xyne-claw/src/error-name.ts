/** An error's kind for a log line: its name and code. The message can quote the text being worked on. */
export function errorName(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const cause = err.cause as { code?: unknown } | undefined;
  const code = (err as { code?: unknown }).code ?? cause?.code;
  return typeof code === "string" ? `${err.name} ${code}` : err.name;
}
