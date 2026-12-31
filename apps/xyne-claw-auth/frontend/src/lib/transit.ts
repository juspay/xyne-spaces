// The browser side of transit lives with the shared code (packages/xyne-claw-shared/browser).
import { useEffect, useState } from "react";
import { openTextMarkers } from "../../../../../packages/xyne-claw-shared/browser/transit";
import { frontendConfig } from "./config";

export * from "../../../../../packages/xyne-claw-shared/browser/transit";
export { hasAnyMarker } from "../../../../../packages/xyne-claw-shared/src/text-refs";

/**
 * `value` with its stored texts (`⟦text⟧` markers: prompts, skills, files, samples) opened for this
 * browser; plain text passes through and a marker it can't open stays. `json` names keys of a Json
 * column (a subagent's samples), whose opened text is JSON: parsed, or dropped while still a marker.
 */
export async function openStoredTexts<T>(value: T, json: readonly string[] = []): Promise<T> {
  const opened = await openTextMarkers(`${frontendConfig.clawApiBaseUrl}/api/v1`, {}, value).catch((err: unknown) => {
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

/** `rows` with the stored texts in `fields` opened, asked for once; every other field stays as it came. */
export async function openStoredFields<T extends object>(rows: readonly T[], fields: ReadonlyArray<keyof T>): Promise<T[]> {
  const opened = await openStoredTexts(rows.map((row) => Object.fromEntries(fields.filter((f) => f in row).map((f) => [f, row[f]]))));
  return rows.map((row, i) => ({ ...row, ...opened[i] }));
}

/** A list row's `value` with its stored texts opened once it is on screen; as it came until then. */
export function useOpenedTexts<T>(value: T): T {
  const [opened, setOpened] = useState<{ from: T; to: T } | null>(null);
  useEffect(() => {
    let live = true;
    void openStoredTexts(value).then((to) => live && setOpened({ from: value, to }));
    return () => {
      live = false;
    };
  }, [value]);
  return opened && opened.from === value ? opened.to : value;
}
