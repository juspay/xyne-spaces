import type {
  APIRequestContext,
  APIResponse,
  Browser,
  BrowserContext,
  Page,
  Response,
} from '@playwright/test';

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  browserType: string;
  viewportWidth: number;
  viewportHeight: number;
}

export interface StoredEntity {
  id?: string;
  name: string;
  url?: string;
}

export interface StoredMessage {
  alias: string;
  baseText: string;
  text: string;
  /** Server message id, captured from the rendered bubble when a scenario needs it. */
  id?: string;
}

/** An uploaded file, keyed by alias, so API steps can reference its server id. */
export interface StoredAttachment {
  alias: string;
  id: string;
  fileName: string;
}

export interface StoredConversation extends StoredEntity {
  messages: Record<string, StoredMessage>;
  /** Set by the channel description steps; read back via `user:<alias>.channels.<alias>.description`. */
  description?: string;
  attachments?: Record<string, StoredAttachment>;
  /** Set for user-1's channel-1 and dm-1: the baseline canvas in that conversation. */
  canvasUrl?: string;
}

export interface StoredProject extends StoredEntity {
  code?: string;
  description?: string;
}

/** A mentionable user group (team). `alias` is what `@` mentions show. */
export interface StoredUserGroup extends StoredEntity {
  alias: string;
}

export interface StoredTicket {
  alias: string;
  title: string;
  description?: string;
  priority?: string;
  status?: string;
  assigneeId?: string;
  id?: string;
  /** Set for baseline tickets: the ticket's thread panel in its channel, opened directly. */
  url?: string;
}

export interface StoredUser {
  alias: string;
  role: 'admin' | 'user';
  id: string;
  email: string;
  name: string;
  workspaceId?: string;
  profilePictureUrl?: string;
  projects: Record<string, StoredProject>;
  channels: Record<string, StoredConversation>;
  dms: Record<string, StoredConversation>;
  tickets: Record<string, StoredTicket>;
  userGroups?: Record<string, StoredUserGroup>;
}

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

class TestContextStore {
  public readonly sessions = new Map<string, BrowserSession>();
  public activeSessionName: string | null = null;
  public readonly storedUsers = new Map<string, StoredUser>();
  private readonly persistentStoredUsers = new Map<string, StoredUser>();
  public lastResponse: APIResponse | Response | null = null;
  public apiRequestContext: APIRequestContext | null = null;

  public get activeSession(): BrowserSession | null {
    if (!this.activeSessionName) return null;
    return this.sessions.get(this.activeSessionName) ?? null;
  }

  public get currentSession(): BrowserSession {
    if (!this.activeSessionName) {
      throw new Error('No active browser session name set. Open a browser session first.');
    }

    const session = this.sessions.get(this.activeSessionName);
    if (!session) {
      throw new Error(
        `Active session "${this.activeSessionName}" not found in sessions map. It may have been released.`
      );
    }

    return session;
  }

  public get activePage(): Page {
    return this.currentSession.page;
  }

  public resetScenarioState(): void {
    this.sessions.clear();
    this.activeSessionName = null;
    this.storedUsers.clear();

    for (const [alias, user] of this.persistentStoredUsers.entries()) {
      this.storedUsers.set(alias, cloneValue(user));
    }

    this.lastResponse = null;
  }

  public registerPersistentStoredUser(user: StoredUser): void {
    this.persistentStoredUsers.set(user.alias, cloneValue(user));
    this.storedUsers.set(user.alias, cloneValue(user));
  }

  public reset(): void {
    this.persistentStoredUsers.clear();
    this.resetScenarioState();
    this.apiRequestContext = null;
  }
}

export const testContext = new TestContextStore();
