/** The Spaces tools' optional host function, attachment ingest. Unset by default: it reports "not available". */

/** Where the claw runtime's ingest reads an attachment: a signed `url` it fetches, or base64 `data`. */
export type SpacesAttachmentSource = { url: string } | { data: string };
export type SpacesAttachmentIngest = { fileName: string; mimeType: string; size: number } & SpacesAttachmentSource;
export type SpacesAttachmentIngestResult = { success?: boolean; files?: Array<{ path: string; content: string }>; error?: string };

export interface McpServersHost {
  /** The claw runtime's `/internal/attachments/ingest` answer. A failure carries its HTTP `status`. */
  ingestAttachments(attachments: SpacesAttachmentIngest[]): Promise<SpacesAttachmentIngestResult>;
}

const NO_HOST: McpServersHost = {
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
