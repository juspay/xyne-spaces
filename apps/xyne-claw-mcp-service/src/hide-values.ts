/** Error text without a connection's credential values: for replies and logs. */
export type Hide = (text: string) => string;

const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v.trim()] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];

/** The host of a value that is a URL, with and without its port: an error can name it alone. */
function hosts(value: string): string[] {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || !URL.canParse(value)) return [];
  const { host, hostname } = new URL(value);
  return [host, hostname.replace(/^\[|\]$/g, "")];
}

/** Hides each value (and a URL's host) as it is, and as a header, URL or JSON text carries it. */
export function hideValues(credentials: Record<string, unknown>): Hide {
  const forms = strings(credentials)
    .flatMap((v) => [v, ...hosts(v)])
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
