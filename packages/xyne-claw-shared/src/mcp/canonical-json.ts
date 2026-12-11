/**
 * The canonical JSON text of a write's arguments (`argsJson`): object keys sorted (JS default
 * string sort, recursively), arrays in order, no whitespace, values as `JSON.stringify` writes
 * them. claw-auth sends it to the data plane with an approved write; the browser signs its
 * sha256 (`args` in a `tool` device signature). The data plane hashes the bytes it receives and
 * never canonicalises, so both sides must use this one function.
 *
 * Browser-safe: no Node imports; `sha256Hex` uses Web Crypto (also global in Node 22).
 */

/**
 * `value` as canonical JSON text (see the file header). Written out directly rather than by
 * re-inserting sorted keys into an object: an object lists integer-like keys ("9", "10") first
 * in numeric order whatever the insertion order, which would break the sort.
 */
export function canonicalJson(value: unknown): string {
  return write(value) ?? "null";
}

/** The text for `value`, or undefined where JSON.stringify would leave it out (undefined, functions). */
function write(value: unknown): string | undefined {
  if (value && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return write((value as { toJSON: () => unknown }).toJSON());
  }
  if (Array.isArray(value)) return `[${value.map((item) => write(item) ?? "null").join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const members: string[] = [];
    for (const key of Object.keys(record).sort()) {
      const text = write(record[key]);
      if (text !== undefined) members.push(`${JSON.stringify(key)}:${text}`);
    }
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Lowercase hex sha256 of `text`'s UTF-8 bytes. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
