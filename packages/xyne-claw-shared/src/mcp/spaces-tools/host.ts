/**
 * Optional host functions for the Spaces tools: canvas ops and attachment ingest. Unset by
 * default, in which case the ops report "not available".
 */

/** Where the claw runtime's ingest reads an attachment: a signed `url` it fetches, or base64 `data`. */
export type SpacesAttachmentSource = { url: string } | { data: string };
export type SpacesAttachmentIngest = { fileName: string; mimeType: string; size: number } & SpacesAttachmentSource;
export type SpacesAttachmentIngestResult = { success?: boolean; files?: Array<{ path: string; content: string }>; error?: string };

export interface McpServersHost {
  /**
   * A canvas read or edit (claw-auth's canvasOp). Canvas content opens only in claw-auth, so
   * elsewhere this throws. A failure carries the HTTP `status` claw-auth would have answered.
   */
  canvas(op: "read" | "edit", body: Record<string, unknown>): Promise<unknown>;
  /** The claw runtime's `/internal/attachments/ingest` answer. A failure carries its HTTP `status`. */
  ingestAttachments(attachments: SpacesAttachmentIngest[]): Promise<SpacesAttachmentIngestResult>;
}

const NO_HOST: McpServersHost = {
  canvas: async () => {
    throw new Error("Canvas tools are not available here.");
  },
  ingestAttachments: async () => {
    throw new Error("Attachment ingest is not available here.");
  },
};

let current: McpServersHost = NO_HOST;

export function setMcpServersHost(host: McpServersHost | null): void {
  current = host ?? NO_HOST;
}

export function serversHost(): McpServersHost {
  return current;
}
