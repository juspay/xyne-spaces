/**
 * Protected ranges: the pure part. No workbook, no DOM.
 */

/** May this person edit a range whose editors are these? An empty list means nobody is singled out. */
export function mayEdit(editors: readonly string[], userId: string | undefined): boolean {
  return editors.length === 0 || (userId !== undefined && editors.includes(userId))
}

/** What to tell someone whose edit was refused. */
export function refusal(description: string): string {
  return description.trim() === '' ? 'This cell is protected and you are not one of its editors.' : `This cell is protected (${description.trim()}) and you are not one of its editors.`
}
