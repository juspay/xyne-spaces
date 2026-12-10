/**
 * Spaces data for Claw's data plane (xyne-claw-encryption src/plane/spaces_transit.rs). Spaces
 * encrypts what its API returns for whoever asks (its transit scheme); a tool call the data plane
 * makes asks for the data plane's own lane, so the Spaces fields in the result come back
 * encrypted to the data plane's key and claw-auth only relays them.
 *
 *   in-process tools  /mcp/call runs with the lane the data plane named (`x-claw-spaces-transit`);
 *                     spacesFetch adds `x-claw-transit-lane` to its Spaces calls.
 *   MCP children      the deployment's lane (`CLAW_SPACES_TRANSIT_VERSION`) in their env
 *                     (`XYNE_SPACES_TRANSIT_LANE`): they only ever serve tool calls.
 *
 * Spaces honours the header only on a Claw agent's token: the reply is then encrypted to the
 * data plane's pinned key (encryption-rust `proxyClient: { role: "claw" }`).
 */
import { callEnv } from "./call-env.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

export const DATA_PLANE_LANE_HEADER = "x-claw-spaces-transit";
const SPACES_LANE_HEADER = "x-claw-transit-lane";

const lane = new AsyncLocalStorage<string>();

/** A lane version: a number, from a header value (the first, when repeated) or env. */
const Lane = z.preprocess((v) => (Array.isArray(v) ? v[0] : v), z.string().regex(/^\d{1,9}$/));

export const parseLane = (raw: unknown): string | undefined => Lane.safeParse(raw).data;

/** Run `fn` with Spaces calls asking for the data plane's lane `version`. */
export function withSpacesTransitLane<T>(version: string, fn: () => T): T {
  return lane.run(version, fn);
}

/** `{ x-claw-transit-lane }` for a Spaces call made now, or `{}`. */
export function spacesTransitLaneHeaders(): Record<string, string> {
  const v = parseLane(lane.getStore() ?? callEnv("XYNE_SPACES_TRANSIT_LANE"));
  return v ? { [SPACES_LANE_HEADER]: v } : {};
}
