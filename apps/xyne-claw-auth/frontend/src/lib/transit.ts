// The browser side of transit lives with the shared code (packages/xyne-claw-shared/browser).
import { useEffect, useState } from "react";
import { openTextMarkers } from "../../../../../packages/xyne-claw-shared/browser/transit";
import { frontendConfig } from "./config";
import { openFields } from "./fields";

export * from "../../../../../packages/xyne-claw-shared/browser/transit";
export { hasAnyMarker } from "../../../../../packages/xyne-claw-shared/src/text-refs";

/**
 * `value` with the stored texts (`⟦text⟧` markers: prompts, skills, files, samples) in `fields` opened
 * for this browser; plain text passes through and a marker it can't open stays. `fields` names the
 * fields that hold one ("skills.skill.content" goes through lists); every other field stays as it came.
 * `json` names keys of a Json column (a subagent's samples), whose opened text is JSON: parsed, or
 * dropped while still a marker.
 */
export async function openStoredTexts<T>(value: T, fields: readonly string[], json: readonly string[] = []): Promise<T> {
  const open = (found: unknown[]) => openTextMarkers(`${frontendConfig.clawApiBaseUrl}/api/v1`, {}, found);
  const opened = await openFields(value, fields, open).catch((err: unknown) => {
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

/** A list row's `value` with the stored text in `field` opened once it is on screen; as it came until then. */
export function useOpenedTexts<T>(value: T, field: string): T {
  const [opened, setOpened] = useState<{ from: T; to: T } | null>(null);
  useEffect(() => {
    let live = true;
    void openStoredTexts(value, [field]).then((to) => live && setOpened({ from: value, to }));
    return () => {
      live = false;
    };
  }, [value, field]);
  return opened && opened.from === value ? opened.to : value;
}
