/**
 *
 * Human explanation of this file :
 *
 * characters a reader of a text does not see. An admin approves what they read, so a text that holds one is refused
 * (claw-auth when a request is sent, the browser again before it asks for the passkey), and the approval screen writes
 * one it has to show as its number: [U+200B].
 *
 *   hasHiddenCharacter  -> does this text hold one?
 *   holdsHiddenCharacter -> does any text in this value hold one, the names of its members included?
 *   visibleText          -> the text with each one written as its number
 *   visible              -> a whole value, every text in it and every member's name written so
 *
 * Hidden : control characters but tab and line feed; the characters Unicode says to show as nothing (zero-width ones,
 * joiners, the soft hyphen, fillers, variation selectors, tags, the marks that set the direction of text); its line
 * separators; the blank Braille pattern; half of a character pair. So an emoji made with a joiner or a variation
 * selector is refused too.
 *
 * Browser-safe: no imports.
 */
const HIDDEN = String.raw`(?![\t\n])[\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\ufff9-\ufffb]`;
const ONE = new RegExp(HIDDEN, "u");
const EACH = new RegExp(HIDDEN, "gu");

export const hasHiddenCharacter = (text: string): boolean => ONE.test(text);

export function holdsHiddenCharacter(value: unknown): boolean {
  if (typeof value === "string") return hasHiddenCharacter(value);
  if (Array.isArray(value)) return value.some(holdsHiddenCharacter);
  return value !== null && typeof value === "object" && Object.entries(value).some(([name, inner]) => hasHiddenCharacter(name) || holdsHiddenCharacter(inner));
}

export const visibleText = (text: string): string => text.replace(EACH, (character) => `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);

export function visible<T>(value: T): T {
  if (typeof value === "string") return visibleText(value) as T;
  if (Array.isArray(value)) return value.map(visible) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([name, inner]) => [visibleText(name), visible(inner as unknown)])) as T;
}
