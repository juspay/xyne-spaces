/**
 * The search index's way in for sealed values. The Vespa encryption gateway in front of the feed
 * URL hashes and encrypts what it is sent, so it needs the text: the documents the Vespa mapper
 * builds take a sealed column through here, and only here, right before indexing.
 */
import { AnyUnreadable, Unreadable, openForEgress } from '@xyne/spec';

/** The text a sealed value holds, for a search document field; plain strings pass through. */
export function textForIndex(value: string | Unreadable<string>): string;
export function textForIndex(value: string | Unreadable<string> | null | undefined): string | null | undefined;
export function textForIndex(value: string | Unreadable<string> | null | undefined): string | null | undefined {
  return value instanceof AnyUnreadable ? openForEgress(value) : value;
}
