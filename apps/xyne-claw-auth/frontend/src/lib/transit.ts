// The browser side of transit lives with the shared code (packages/xyne-claw-shared/browser).
import { useEffect, useState } from "react";
import { openTextMarkers } from "../../../../../packages/xyne-claw-shared/browser/transit";
import { rememberConfigs } from "../../../../../packages/xyne-claw-shared/browser/agent-config";
import type { StoredTexts } from "../../../../../packages/xyne-claw-shared/src/stored-texts";
import { frontendConfig } from "./config";

export * from "../../../../../packages/xyne-claw-shared/browser/transit";
export { hasAnyMarker, textInput } from "../../../../../packages/xyne-claw-shared/src/text-refs";

/**
 * `value`, a reply holding `kind`, with its stored texts opened for this browser in the fields that
 * hold them (packages/xyne-claw-shared/src/stored-texts.ts); plain text passes through and a marker
 * it can't open stays. `json` names keys of a Json column (a subagent's samples), whose opened text
 * is JSON: parsed, or dropped while still a marker.
 */
export async function openStoredTexts<T>(value: T, kind: StoredTexts, json: readonly string[] = []): Promise<T> {
  rememberConfigs(value);
  const opened = await openTextMarkers(`${frontendConfig.clawApiBaseUrl}/api/v1`, {}, value, kind).catch((err: unknown) => {
    console.warn(`[texts] not opened: ${String(err)}`);
    return value;
  });
  if (!json.length || typeof opened !== "object" || opened === null) return opened;
  const out: Record<string, unknown> = { ...(opened as Record<string, unknown>) };
  for (const k of json) if (typeof out[k] === "string") out[k] = parsed(out[k]);
  return out as T;
}

/** JSON text's value; undefined for a marker or anything else that isn't JSON. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A list row's `value` with its stored texts opened once it is on screen; as it came until then. */
export function useOpenedTexts<T>(value: T, kind: StoredTexts): T {
  const [opened, setOpened] = useState<{ from: T; to: T } | null>(null);
  useEffect(() => {
    let live = true;
    void openStoredTexts(value, kind).then((to) => live && setOpened({ from: value, to }));
    return () => {
      live = false;
    };
  }, [value, kind]);
  return opened && opened.from === value ? opened.to : value;
}
