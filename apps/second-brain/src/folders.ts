import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "./config.js";
import { HttpError, ensureBrain } from "./store.js";
import { FOLDER_SCHEMA, feedDoc, vespaDocId } from "./vespa.js";

export const FOLDER_ID_RE = /^fd_[0-9a-f]{10}$/;

/** A folder the user uploaded (or a Spaces channel). Referenced everywhere by `docId`, never by path. */
export interface Folder {
  docId: string;
  name: string;
  /** Display path, e.g. "notes/ml". Unique per user; can change on rename without breaking references. */
  path: string;
  parentId: string;
  /** Folders above this one, root first. */
  ancestorIds: string[];
  /** "folder" for uploads; "channel" for a Spaces channel, etc. */
  kind?: string;
  createdAt: string;
}

interface FolderFile {
  folders: Record<string, Folder>;
}

const file = (userId: string) => join(ensureBrain(userId).root, ".brain", "folders.json");

export function readFolders(userId: string): Record<string, Folder> {
  const f = file(userId);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as FolderFile).folders : {};
}

function writeFolders(userId: string, folders: Record<string, Folder>): void {
  const f = file(userId);
  writeFileSync(`${f}.tmp`, JSON.stringify({ folders } satisfies FolderFile, null, 2));
  renameSync(`${f}.tmp`, f);
}

/** Split an uploaded file's relative path into its folder segments ("a/b/c.md" -> ["a", "b"]). */
export function folderSegments(origin: string): string[] {
  const parts = origin.replace(/\\/g, "/").split("/").map((p) => p.trim());
  parts.pop();
  return parts.filter((p) => p && p !== "." && p !== "..");
}

export async function syncFolder(userId: string, f: Folder): Promise<void> {
  await feedDoc(FOLDER_SCHEMA, vespaDocId(userId, f.docId), {
    docId: f.docId,
    ownerId: userId,
    orgId: CONFIG.orgId,
    workspaceId: CONFIG.workspaceId,
    name: f.name,
    path: f.path,
    kind: f.kind ?? "folder",
    parentId: f.parentId,
    ancestorIds: f.ancestorIds,
    createdAt: Date.parse(f.createdAt) || Date.now(),
  });
}

/**
 * Get (or create) the folder chain for a path and return the leaf folder.
 * Returns null for files uploaded at the top level.
 */
export async function ensureFolderPath(userId: string, segments: string[], leafKind?: string): Promise<Folder | null> {
  if (!segments.length) return null;
  const folders = readFolders(userId);
  const byPath = new Map(Object.values(folders).map((f) => [f.path, f]));
  const created: Folder[] = [];
  let parent = null as Folder | null;
  for (let i = 0; i < segments.length; i++) {
    const path = segments.slice(0, i + 1).join("/");
    let f = byPath.get(path);
    if (!f) {
      f = {
        docId: `fd_${randomBytes(5).toString("hex")}`,
        name: segments[i]!,
        path,
        parentId: parent?.docId ?? "",
        ancestorIds: parent ? [...parent.ancestorIds, parent.docId] : [],
        kind: i === segments.length - 1 && leafKind ? leafKind : "folder",
        createdAt: new Date().toISOString(),
      };
      folders[f.docId] = f;
      byPath.set(path, f);
      created.push(f);
    }
    parent = f;
  }
  if (created.length) {
    writeFolders(userId, folders);
    for (const f of created) await syncFolder(userId, f);
  }
  return parent;
}

/** A folder and everything above it: what gets stored in folderIds so ancestors match too. */
export function withAncestors(f: Folder): string[] {
  return [...f.ancestorIds, f.docId];
}

/** Expand direct folder ids to direct + ancestor ids, dropping unknown ones. */
export function expandFolderIds(userId: string, direct: string[], folders = readFolders(userId)): string[] {
  const out = new Set<string>();
  for (const id of direct) {
    const f = folders[id];
    if (f) for (const a of withAncestors(f)) out.add(a);
  }
  return [...out].sort();
}

/** Accept a folder docId or a path like "notes/ml"; return the docId. */
export function resolveFolder(userId: string, ref: string): string {
  const folders = readFolders(userId);
  if (FOLDER_ID_RE.test(ref) && folders[ref]) return ref;
  const clean = ref.replace(/^\/+|\/+$/g, "");
  const hit = Object.values(folders).find((f) => f.path === clean);
  if (!hit) throw new HttpError(404, `No folder ${ref}`);
  return hit.docId;
}
