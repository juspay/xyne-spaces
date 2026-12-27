export const base64 = (text: string): string[] => {
  const padded = Buffer.from(text).toString("base64");
  return [padded, padded.replace(/=+$/, ""), Buffer.from(text).toString("base64url")];
};

/** As a URL's own password is written. */
const userinfo = (text: string): string => {
  const url = new URL("https://h/");
  url.password = text;
  return url.password;
};
const unicode = (text: string, which: RegExp): string => text.replace(which, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** A value as it is and as a header, URL, form or JSON text carries it. */
export function encodedForms(value: string): string[] {
  // Lone surrogates replaced: encodeURI throws on one.
  const wellFormed = Buffer.from(value).toString();
  const component = encodeURIComponent(wellFormed);
  // Python's quote writes these too, and leaves "/".
  const strict = component.replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  const percent = [component, strict, strict.replaceAll("%2F", "/"), encodeURI(wellFormed), userinfo(wellFormed), new URLSearchParams([["", wellFormed]]).toString().slice(1)];
  const json = JSON.stringify(value).slice(1, -1);
  // Python escapes what isn't ASCII, Go these three.
  const forms = [value, ...base64(value), ...percent, ...percent.map((form) => form.replace(/%../g, (hex) => hex.toLowerCase())), json, unicode(json, /[\u0080-\uffff]/g), unicode(json, /[<>&]/g)];
  return [...new Set(forms)];
}

/** The forms in the order to replace them, the longest first: one can hold another. */
export const longestFirst = (forms: string[]): string[] => [...new Set(forms)].filter(Boolean).sort((a, b) => b.length - a.length);

/** `text` with each form replaced; `forms` from longestFirst. */
export function hideForms(text: string, forms: string[]): string {
  return forms.reduce((t, form) => t.replaceAll(form, "[hidden]"), text);
}
