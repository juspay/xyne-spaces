/** Error text without a connection's credential values: for replies and logs. */
export type Hide = (text: string) => string;

const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v.trim()] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];

/** Hides each value as it is, and as a header, URL or JSON text carries it. */
export function hideValues(credentials: Record<string, unknown>): Hide {
  const forms = strings(credentials)
    .filter((v) => v.length >= 4)
    .flatMap((v) => {
      const bytes = Buffer.from(v);
      // Lone surrogates replaced: encodeURI throws on one.
      const wellFormed = bytes.toString();
      return [v, bytes.toString("base64"), encodeURIComponent(wellFormed), encodeURI(wellFormed), JSON.stringify(v).slice(1, -1)];
    })
    // The longest first: one value can hold another.
    .sort((a, b) => b.length - a.length);
  return (text) => forms.reduce((t, form) => t.replaceAll(form, "[hidden]"), text);
}
