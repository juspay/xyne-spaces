
/** The extension withKeptExtension keeps: after the last dot, as written, no dot; null when none. */
export function keptExtensionOf(current: string): string | null {
  const dot = current.lastIndexOf(".");
  if (dot <= 0 || dot === current.length - 1) return null;
  return current.slice(dot + 1);
}
