/**
 * The Gmail API, for the proactive inbox worker. claw-auth never holds the person's Google
 * token: every request goes through `send`, which the worker points at the data plane's
 * connection proxy (ingest.ts gmailClientFor). The data plane adds the bearer token under the
 * person's "gmail-inbox" delegation and allows only this API's URLs.
 */
export const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

/** One Gmail API request; answers the upstream status and body (JSON or text). */
export type GmailTransport = (request: { method: "GET" | "POST"; url: string; body?: unknown }) => Promise<{ status: number; body: unknown }>;

export class GmailApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GmailApiError";
  }
}

export interface GmailHeader {
  name: string;
  value: string;
}

export interface GmailPart {
  mimeType?: string;
  headers?: GmailHeader[];
  body?: { data?: string; size?: number };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

export interface GmailHistoryPage {
  history?: Array<{ messagesAdded?: Array<{ message?: { id?: string; threadId?: string } }> }>;
  historyId?: string;
  nextPageToken?: string;
}

export const METADATA_HEADERS = [
  "From",
  "To",
  "Cc",
  "Subject",
  "Date",
  "List-Unsubscribe",
  "List-Id",
  "Precedence",
  "Auto-Submitted",
] as const;

export class GmailClient {
  constructor(private readonly send: GmailTransport) {}

  private async call<T>(path: string, init: { method?: "GET" | "POST"; query?: Record<string, string | string[]>; body?: unknown } = {}): Promise<T> {
    const url = new URL(`${GMAIL_BASE}${path}`);
    for (const [k, v] of Object.entries(init.query ?? {})) {
      for (const item of Array.isArray(v) ? v : [v]) url.searchParams.append(k, item);
    }
    const method = init.method ?? "GET";
    const res = await this.send({ method, url: url.toString(), ...(init.body !== undefined ? { body: init.body } : {}) });
    if (res.status < 200 || res.status >= 300) {
      const text = typeof res.body === "string" ? res.body : JSON.stringify(res.body ?? "");
      throw new GmailApiError(res.status, `gmail ${method} ${path} → ${res.status}: ${text.slice(0, 200)}`);
    }
    if (res.status === 204 || res.body === undefined || res.body === null || res.body === "") return undefined as T;
    return (typeof res.body === "string" ? JSON.parse(res.body) : res.body) as T;
  }

  profile(): Promise<{ emailAddress: string; historyId: string }> {
    return this.call("/profile");
  }

  watch(topicName: string): Promise<{ historyId: string; expiration: string }> {
    return this.call("/watch", {
      method: "POST",
      body: { topicName, labelIds: ["INBOX", "SENT"], labelFilterBehavior: "INCLUDE" },
    });
  }

  stop(): Promise<void> {
    return this.call("/stop", { method: "POST", body: {} });
  }

  history(startHistoryId: string, pageToken?: string): Promise<GmailHistoryPage> {
    return this.call("/history", {
      query: {
        startHistoryId,
        historyTypes: "messageAdded",
        maxResults: "500",
        ...(pageToken ? { pageToken } : {}),
      },
    });
  }

  recentMessageIds(query: string, maxResults: number): Promise<{ messages?: Array<{ id: string; threadId: string }> }> {
    return this.call("/messages", { query: { q: query, maxResults: String(maxResults) } });
  }

  messageMetadata(id: string): Promise<GmailMessage> {
    return this.call(`/messages/${encodeURIComponent(id)}`, {
      query: { format: "metadata", metadataHeaders: [...METADATA_HEADERS] },
    });
  }

  thread(id: string): Promise<{ id: string; messages?: GmailMessage[] }> {
    return this.call(`/threads/${encodeURIComponent(id)}`, { query: { format: "full" } });
  }
}
