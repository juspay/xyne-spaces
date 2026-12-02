// Canvases whose local Yjs edits have not reached the server yet. Read outside
// React (e.g. before a programmatic reload) to avoid dropping those edits.
const unsynced = new Set<symbol>();

export function setCanvasUnsynced(id: symbol, hasChanges: boolean): void {
  if (hasChanges) unsynced.add(id);
  else unsynced.delete(id);
}

export function hasUnsyncedCanvasChanges(): boolean {
  return unsynced.size > 0;
}
