/**
 * Comment threads: the pure parts. No workbook, no DOM.
 */
export interface Author {
  /** Stable id from the host application. */
  id: string
  name: string
}

export interface Reply {
  id: string
  author: Author
  /** Milliseconds since the epoch, on the author's clock. */
  at: number
  text: string
}

/**
 * Replies in the order to show them. Clocks differ between people, so the
 * time alone cannot order two replies made at the same moment; the id settles
 * it the same way for everyone.
 */
export function orderReplies(replies: Reply[]): Reply[] {
  return [...replies].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** "just now", "5 min ago", "3 h ago", or the date. */
export function timeAgo(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const initial = (name: string): string => (name.trim()[0] ?? '?').toUpperCase()
