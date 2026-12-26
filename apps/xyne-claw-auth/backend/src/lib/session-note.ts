import { createHmac, timingSafeEqual } from "node:crypto";
import { CONFIG } from "../config.js";

function noteMac(key: string, json: string): string {
  return createHmac("sha256", CONFIG.actionSigningKey)
    .update("claw-session-note.v1.")
    .update(JSON.stringify(key))
    .update(json)
    .digest("base64url");
}

export function signNote(key: string, value: unknown): string {
  const json = JSON.stringify(value);
  return `${noteMac(key, json)}.${json}`;
}

export function readNote<T>(key: string, raw: string | null): T | null {
  if (!raw) return null;
  const separator = raw.indexOf(".");
  if (separator < 1) return null;
  const json = raw.slice(separator + 1);
  const given = Buffer.from(raw.slice(0, separator));
  const expected = Buffer.from(noteMac(key, json));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return JSON.parse(json) as T;
}
