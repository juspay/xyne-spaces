const base64 = (text: string): string[] => {
  const padded = Buffer.from(text).toString("base64");
  return [padded, padded.replace(/=+$/, ""), Buffer.from(text).toString("base64url")];
};

/** A value as it is and as a header, URL, form or JSON text carries it. */
export function encodedForms(value: string): string[] {
  // Lone surrogates replaced: encodeURI throws on one.
  const wellFormed = Buffer.from(value).toString();
  const percent = [encodeURIComponent(wellFormed), encodeURI(wellFormed), new URLSearchParams([["", wellFormed]]).toString().slice(1)];
  return [value, ...base64(value), ...percent, ...percent.map((form) => form.replace(/%../g, (hex) => hex.toLowerCase())), JSON.stringify(value).slice(1, -1)];
}

/** `text` with each form replaced, the longest first: one can hold another. */
export function hideForms(text: string, forms: string[]): string {
  return [...new Set(forms)].sort((a, b) => b.length - a.length).reduce((t, form) => (form ? t.replaceAll(form, "[hidden]") : t), text);
}
