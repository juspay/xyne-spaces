// The client is aliased to this repository's source in vite.config.ts; these are the parts the demo uses.
declare module '@y-sweet/client' {
  import type * as Y from 'yjs'
  import type { Awareness } from 'y-protocols/awareness'
  export type YSweetStatus = 'offline' | 'connecting' | 'error' | 'handshaking' | 'connected'
  export interface ClientToken {
    url: string
    baseUrl: string
    docId: string
    token?: string
  }
  export interface YSweetProvider {
    awareness: Awareness
    status: YSweetStatus
    hasLocalChanges: boolean
    on(event: 'connection-status', cb: (status: YSweetStatus) => void): void
    on(event: 'local-changes', cb: (hasLocalChanges: boolean) => void): void
    destroy(): void
  }
  export function createYjsProvider(doc: Y.Doc, docId: string, auth: string | (() => Promise<ClientToken>), options?: { offlineSupport?: boolean; awareness?: Awareness }): YSweetProvider
}
