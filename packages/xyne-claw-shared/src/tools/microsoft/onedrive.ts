/**
 * Microsoft OneDrive API helpers (via Microsoft Graph).
 */

import { PDFParse } from "pdf-parse";
import { microsoftFetch } from "./oauth.js";

import { createLogger } from "../../logger.js";
import { MICROSOFT_HOSTS, providerFetch } from "../../mcp/outbound.js";
import { docxToText, xlsxToText } from "../../attachments/office-text.js";
import { orTooLarge, readDownload, type FileContent } from "../file-limits.js";
const log = createLogger("onedrive");

const BASE = "https://graph.microsoft.com/v1.0/me/drive";

interface DriveItem {
  id: string;
  name: string;
  size?: number;
  webUrl?: string;
  file?: { mimeType: string };
  folder?: { childCount: number };
  lastModifiedDateTime?: string;
  createdBy?: { user?: { displayName?: string } };
}

interface SearchResponse {
  value: DriveItem[];
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDriveItem(item: DriveItem): string {
  const type = item.folder ? `📁 Folder (${item.folder.childCount} items)` : `📄 ${item.file?.mimeType ?? "file"}`;
  const size = item.size ? ` — ${formatSize(item.size)}` : "";
  return [
    `[${item.id}] ${item.name}`,
    `  Type: ${type}${size}`,
    ...(item.lastModifiedDateTime ? [`  Modified: ${item.lastModifiedDateTime}`] : []),
    ...(item.webUrl ? [`  URL: ${item.webUrl}`] : []),
  ].join("\n");
}

/** Extract a OneDrive/SharePoint item ID from a URL or accept a raw ID. */
function extractItemId(urlOrId: string): { type: "id" | "path" | "url"; value: string } {
  // Raw ID (no slashes, no dots in front)
  if (/^[A-Za-z0-9!_-]+$/.test(urlOrId) && urlOrId.length > 10) {
    return { type: "id", value: urlOrId };
  }
  // Path-like: /Documents/file.docx
  if (urlOrId.startsWith("/")) {
    return { type: "path", value: urlOrId };
  }
  // URL
  return { type: "url", value: urlOrId };
}

/** Search files in OneDrive by name or content. */
export async function searchFiles(
  token: string,
  query: string,
  maxResults: number,
): Promise<string> {
  if (!query || query.trim().length === 0) {
    throw new Error("search constraint 'query' must not be empty");
  }
  let url: string;
  if (query === "*") {
    // The Graph API blocks '*' in search queries, so we list the root directory instead
    url = `${BASE}/root/children?$top=${maxResults}&$select=id,name,size,webUrl,file,folder,lastModifiedDateTime,createdBy`;
  } else {
    url = `${BASE}/root/search(q='${encodeURIComponent(query)}')?$top=${maxResults}&$select=id,name,size,webUrl,file,folder,lastModifiedDateTime,createdBy`;
  }

  const result = (await microsoftFetch(url, token)) as SearchResponse;

  if (!result.value || result.value.length === 0) {
    return `No files found for "${query}".`;
  }

  const lines = result.value.map(formatDriveItem);
  return `Found ${result.value.length} item(s):\n\n${lines.join("\n\n")}`;
}

/** Read/download a OneDrive file. Returns text content for known text types. */
export function readFile(token: string, fileUrlOrId: string): Promise<FileContent> {
  return orTooLarge(() => readFileContent(token, fileUrlOrId));
}

async function readFileContent(token: string, fileUrlOrId: string): Promise<FileContent> {
  const ref = extractItemId(fileUrlOrId);

  let itemUrl: string;
  if (ref.type === "id") {
    itemUrl = `${BASE}/items/${encodeURIComponent(ref.value)}`;
  } else if (ref.type === "path") {
    itemUrl = `${BASE}/root:${encodeURI(ref.value)}`;
  } else {
    // For share links, use the shares API
    const encodedUrl = Buffer.from(ref.value).toString("base64")
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    itemUrl = `https://graph.microsoft.com/v1.0/shares/u!${encodedUrl}/driveItem`;
  }

  // Get metadata (without $select to include @microsoft.graph.downloadUrl)
  const meta = (await microsoftFetch(itemUrl, token)) as DriveItem & {
    "@microsoft.graph.downloadUrl"?: string;
  };

  if (meta.folder) {
    return { text: `"${meta.name}" is a folder, not a file. Use microsoft-onedrive-search to browse its contents.`, mime: "text/plain" };
  }

  const mimeType = meta.file?.mimeType ?? "application/octet-stream";
  const name = meta.name;
  const downloadUrl = meta["@microsoft.graph.downloadUrl"];

  // Helper to download the file content as a Buffer
  async function downloadContent(): Promise<Buffer | null> {
    // Prefer the pre-authenticated downloadUrl (no auth header needed)
    if (downloadUrl) {
      const response = await providerFetch(downloadUrl, MICROSOFT_HOSTS, {}, { followRedirects: true });
      if (response.ok) return await readDownload(response);
      log.error(`[onedrive] downloadUrl fetch failed: ${response.status}`);
    }
    // Fallback to /content endpoint
    const response = await providerFetch(`${itemUrl}/content`, MICROSOFT_HOSTS, {
      headers: { Authorization: `Bearer ${token}` },
    }, { followRedirects: true });
    if (response.ok) return await readDownload(response);
    log.error(`[onedrive] /content fetch failed: ${response.status}`);
    return null;
  }

  // Text files: download and decode
  const TEXT_MIMES = new Set(["text/plain", "text/csv", "text/html", "text/markdown", "application/json", "application/xml", "text/xml"]);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")).toLowerCase() : "";
  const TEXT_EXTS = new Set([".txt", ".csv", ".json", ".xml", ".html", ".md", ".yml", ".yaml", ".js", ".ts", ".py", ".sql", ".sh", ".log"]);

  if (TEXT_MIMES.has(mimeType) || TEXT_EXTS.has(ext)) {
    const buffer = await downloadContent();
    if (buffer) {
      const text = buffer.toString("utf-8");
      return { text: `File: ${name}\n\n${text}`, mime: mimeType };
    }
  }

  // Images
  const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
  if (IMAGE_MIMES.has(mimeType)) {
    const buffer = await downloadContent();
    if (buffer) {
      return {
        text: `Image: ${name} (${mimeType}, ${formatSize(buffer.length)})`,
        dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
        mime: mimeType,
      };
    }
  }

  // PDFs — extract text with pdf-parse
  if (mimeType === "application/pdf") {
    const buffer = await downloadContent();
    if (buffer) {
      const parser = new PDFParse({ data: new Uint8Array(buffer) });
      try {
        const result = await parser.getText();
        const content = result.text.trim();
        return { text: `File: ${name} (PDF, ${result.total} pages)\n\n${content}`, mime: "application/pdf" };
      } catch (e) {
        log.error(`[onedrive] PDF parse failed for ${name}:`, e);
        return { text: `File: ${name} (PDF)\nFailed to extract text. Use the URL to open in browser.\nURL: ${meta.webUrl}`, mime: "application/pdf" };
      } finally {
        await parser.destroy().catch(() => {});
      }
    }
  }

  // Word documents (.docx) — extract text from its XML
  const OFFICE_WORD_MIMES = new Set([
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
  ]);
  if (OFFICE_WORD_MIMES.has(mimeType) || ext === ".docx") {
    const buffer = await downloadContent();
    if (buffer) {
      const content = await docxToText(buffer);
      if (content) {
        return { text: `File: ${name} (Word document)\n\n${content}`, mime: "text/plain" };
      }
      log.error(`[onedrive] docx parse returned empty for ${name} (${buffer.length} bytes)`);
    }
  }

  // Excel documents (.xlsx) — extract as CSV from its XML
  const OFFICE_EXCEL_MIMES = new Set([
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel",
  ]);
  if (OFFICE_EXCEL_MIMES.has(mimeType) || ext === ".xlsx") {
    const buffer = await downloadContent();
    if (buffer) {
      const content = await xlsxToText(buffer);
      if (content) {
        return { text: `File: ${name} (Excel spreadsheet)\n\n${content}`, mime: "text/csv" };
      }
      log.error(`[onedrive] xlsx parse returned empty for ${name} (${buffer.length} bytes)`);
    }
  }

  return { text: `File: ${name} (${mimeType}, ${formatSize(meta.size ?? 0)})\nURL: ${meta.webUrl}\n\nBinary file — cannot display content. Use the URL to open in browser.`, mime: mimeType };
}
