import { encodedForms, hideForms, longestFirst } from "../encoded-forms.js";

/** The start of a failed reply's body, without the values the request signed in with. */
export function errorStart(body: string, signedInWith: Array<string | undefined>, length = 300): string {
  return hideForms(body, longestFirst(signedInWith.flatMap((value) => (value ? encodedForms(value) : [])))).slice(0, length);
}
