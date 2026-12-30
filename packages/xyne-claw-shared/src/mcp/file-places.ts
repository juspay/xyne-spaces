/**
 * The google and microsoft MCP servers each run in a sandbox of their own and can't see each other,
 * so the MCP service holds the places for the files they read: a server asks it for one when it has
 * a file in hand, and says when the file is read.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { EmptyResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ReaderBusyError, takeFilePlace, type ReaderSetup } from "../reader/index.js";

/** The server numbers the places it asks for, and gives each back by its number: taken, or still waited for. */
const params = z.object({ place: z.number() });
const TakePlace = z.object({ method: z.literal("xyne/file-place/take"), params });
const PlaceBack = z.object({ method: z.literal("notifications/xyne/file-place/back"), params });

/** Longer than a file may wait and be read (reader/index.ts): a server that never answers loses its place then. */
const HELD_AT_MOST_MS = 45_000;

/** The server's side: its files' places come from the service. */
export function placesFromService(server: Server): NonNullable<ReaderSetup["takeFilePlace"]> {
  const peer = server as unknown as Client<z.infer<typeof TakePlace>, z.infer<typeof PlaceBack>>;
  let last = 0;
  return async (signal) => {
    const params = { place: ++last };
    const back = () => void peer.notification({ method: "notifications/xyne/file-place/back", params }).catch(() => undefined);
    try {
      await peer.request({ method: "xyne/file-place/take", params }, EmptyResultSchema, signal ? { signal } : {});
    } catch (err) {
      back();
      signal?.throwIfAborted();
      throw err instanceof Error && err.message.includes(new ReaderBusyError("files").message) ? new ReaderBusyError("files") : err;
    }
    return back;
  };
}

/** The service's side, for one server's session; `close` when it ends. */
export function givePlaces(client: Client, person: string): { close: () => void } {
  const places = new Map<number, AbortController>();
  client.setRequestHandler(TakePlace, async ({ params: { place } }) => {
    const over = new AbortController();
    places.set(place, over);
    try {
      const release = await takeFilePlace(person, over.signal);
      const timer = setTimeout(() => over.abort(), HELD_AT_MOST_MS);
      const done = () => {
        clearTimeout(timer);
        places.delete(place);
        release();
      };
      if (over.signal.aborted) done();
      else over.signal.addEventListener("abort", done, { once: true });
      return {};
    } catch (err) {
      places.delete(place);
      throw err;
    }
  });
  client.setNotificationHandler(PlaceBack, ({ params: { place } }) => places.get(place)?.abort());
  return { close: () => places.forEach((over) => over.abort()) };
}
