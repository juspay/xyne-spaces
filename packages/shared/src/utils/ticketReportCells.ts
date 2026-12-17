/** Cell rules of the ticket export, shared by the backend (its rows) and the dashboard (encrypted text, the file). */

const FORMULA_TRIGGERS = ['=', '+', '-', '@', '\t', '\r', '\n'];
const OPAQUE_DATABASE_ID_PATTERNS = [
  /^c[a-z0-9]{20,}$/i,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{24}$/i,
];

export function redactOpaqueExportIdentifier(value: string): string {
  return OPAQUE_DATABASE_ID_PATTERNS.some(pattern => pattern.test(value)) ? 'Unavailable' : value;
}

/** A cell's text as the file holds it: no database ids, and nothing a spreadsheet runs as a formula. */
export function sanitizeExportText(value: string): string {
  const text = redactOpaqueExportIdentifier(value);
  return FORMULA_TRIGGERS.some(trigger => text.startsWith(trigger)) ? "'" + text.replace(/'/g, "''") : text;
}

export function flattenExportValues(value: unknown): string[] {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value)) return value.flatMap(item => flattenExportValues(item));
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const preferred = record['label'] ?? record['name'] ?? record['value'] ?? record['id'];
    return preferred === undefined ? [JSON.stringify(record)] : flattenExportValues(preferred);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
      (trimmed.startsWith('{') && trimmed.endsWith('}'))
    ) {
      try {
        return flattenExportValues(JSON.parse(trimmed));
      } catch {
        return [value];
      }
    }
  }
  return [String(value)];
}

/** A text field's value as the export shows it; null for none. */
export function exportTextValue(value: string): string | null {
  const values = flattenExportValues(value).map(redactOpaqueExportIdentifier);
  return values.length === 0 ? null : values.join(', ');
}
