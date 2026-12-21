// This page's opener for list markers (lib/listMarkers.ts): what it opened is kept for the page's lifetime.
import { currentDevice, HttpError } from "./device";
import { TransitReader } from "./transit";
import { frontendConfig } from "./config";
import { createListMarkerOpener, type MarkerRow } from "./listMarkers";

const readers = new Map<string, TransitReader>();

/** This page's opener: each group is opened by its agent's chat endpoint and signed by this browser's device. */
const pageOpener = createListMarkerOpener(async (slug, conversationId, ids) => {
  // Without an approved device nothing can be signed: the rows stay as they are and open after an approval.
  if (!(await currentDevice())) throw new HttpError(403, "device-not-approved");
  let reader = readers.get(slug);
  if (!reader) {
    reader = new TransitReader(`${frontendConfig.clawApiBaseUrl}/api/v1/agent-chat/${slug}/chat`, {});
    readers.set(slug, reader);
  }
  return reader.openRefs(conversationId, ids);
});

/** Opens the markers `rows` need (see `createListMarkerOpener`); read the results with `openedMarkerText`. Never rejects. */
export function openListMarkers(rows: readonly MarkerRow[]): Promise<void> {
  return pageOpener.open(rows);
}

/** The opened text of reference `id`, when this page has opened it. */
export function openedMarkerText(id: string): string | undefined {
  return pageOpener.text(id);
}
