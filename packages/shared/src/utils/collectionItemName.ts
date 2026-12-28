/** A Brain page's file is stored under its page id: a person's or a deal's name is never a readable file name. */
const BRAIN_PAGE_FILE_RE = /^p_[0-9a-f]{20}\.md$/;

/**
 * The name to show for a Knowledge Base file. A Brain page's own name is its attachment's `originalFilename`, which is
 * stored encrypted and arrives decrypted; while it can't be read, the stored file name stands. Any other file has its name.
 */
export function collectionItemName(item: {
  name: string;
  attachment?: { originalFilename?: string | null } | null | undefined;
}): string {
  if (!BRAIN_PAGE_FILE_RE.test(item.name)) return item.name;
  const shown = item.attachment?.originalFilename;
  return shown && shown !== item.name && !shown.startsWith('ENC:') ? `${shown}.md` : item.name;
}
