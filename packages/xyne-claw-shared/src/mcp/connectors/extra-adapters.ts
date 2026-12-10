import type { McpAdapter } from "./types.js";

/** Adapters for additional connectors, by server type, added to STATIC_ADAPTERS. None by default. */
export const EXTRA_ADAPTERS: Readonly<Record<string, McpAdapter>> = {};
