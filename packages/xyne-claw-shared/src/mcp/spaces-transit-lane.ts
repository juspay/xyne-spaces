/**
 * Spaces data for Claw's data plane (xyne-claw-encryption src/plane/spaces_transit.rs). Spaces
 * encrypts what its API returns for whoever asks (its transit scheme); a Spaces tool call the data
 * plane drives (the call record, xyne-spaces-client.ts) asks for the data plane's lane
 * (`spaces.lane`) with `x-claw-transit-lane`, so Spaces fields come back encrypted to the data
 * plane's key and only the data plane opens them.
 *
 * Spaces honours the header only on a Claw agent's token: the reply is then encrypted to the
 * data plane's pinned key (encryption-rust `proxyClient: { role: "claw" }`).
 */
import { z } from "zod";

export const SPACES_LANE_HEADER = "x-claw-transit-lane";

/** A lane version: a number, from a header value (the first, when repeated) or the call record. */
const Lane = z.preprocess((v) => (Array.isArray(v) ? v[0] : v), z.string().regex(/^\d{1,9}$/));

export const parseLane = (raw: unknown): string | undefined => Lane.safeParse(raw).data;
