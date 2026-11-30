import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { IndexeddbPersistence } from 'y-indexeddb'
import { createYjsProvider } from '@y-sweet/client'

export type ConnectionState = 'local' | 'connecting' | 'connected' | 'offline'

export interface Connection {
  awareness: Awareness
  /** "server" when a Y-Sweet server is syncing the document, "local" when it lives only in this browser. */
  mode: 'server' | 'local'
  state(): ConnectionState
  /** Subscribe to state changes; returns the unsubscribe function. */
  onState(cb: (s: ConnectionState) => void): () => void
}

const AUTH = '/api/ysweet-auth'

async function fetchToken(docId: string) {
  const res = await fetch(AUTH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ docId }) })
  if (!res.ok) throw new Error(`auth ${res.status}`)
  return res.json()
}

/** True when the backend can hand out Y-Sweet tokens; false means "run local-only". */
async function serverConfigured(docId: string): Promise<boolean> {
  try {
    const token = await fetchToken(docId)
    return typeof token?.url === 'string'
  } catch {
    return false
  }
}

/**
 * Attach the document to its storage and its peers, and resolve once the
 * locally known state has loaded - so the caller can tell a new document from
 * one that simply has not arrived yet.
 */
export async function connect(doc: Y.Doc, docId: string): Promise<Connection> {
  if (await serverConfigured(docId)) {
    // Y-Sweet: websocket sync through the server, with its own IndexedDB cache for offline use.
    const provider = createYjsProvider(doc, docId, () => fetchToken(docId), { offlineSupport: true })
    const listeners = new Set<(s: ConnectionState) => void>()
    const map = (s: string): ConnectionState => (s === 'connected' ? 'connected' : s === 'offline' || s === 'error' ? 'offline' : 'connecting')
    provider.on('connection-status', (s) => listeners.forEach((cb) => cb(map(s))))
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 4000) // offline-first: do not block the UI on the network
      provider.on('connection-status', (s) => {
        if (s === 'connected') {
          clearTimeout(timer)
          // Give the initial sync message a moment to apply before deciding the document is new.
          setTimeout(resolve, 150)
        }
      })
      if (provider.status === 'connected') (clearTimeout(timer), resolve())
    })
    return { awareness: provider.awareness, mode: 'server', state: () => map(provider.status), onState: (cb) => (listeners.add(cb), () => void listeners.delete(cb)) }
  }

  // Local-only: IndexedDB for persistence, BroadcastChannel so tabs of this browser collaborate.
  const awareness = new Awareness(doc)
  const persistence = new IndexeddbPersistence(`xyne-sheets:${docId}`, doc)
  await persistence.whenSynced
  const remote = { transport: 'broadcast' }
  const channel = new BroadcastChannel(`xyne-sheets:${docId}`)
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== remote) channel.postMessage({ t: 'doc', u: update })
  })
  awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin !== remote) channel.postMessage({ t: 'aw', u: encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed]) })
  })
  channel.onmessage = (e: MessageEvent<{ t: string; u?: Uint8Array }>) => {
    const m = e.data
    if (m.t === 'doc' && m.u) Y.applyUpdate(doc, m.u, remote)
    else if (m.t === 'aw' && m.u) applyAwarenessUpdate(awareness, m.u, remote)
    else if (m.t === 'hello') {
      channel.postMessage({ t: 'doc', u: Y.encodeStateAsUpdate(doc) })
      channel.postMessage({ t: 'aw', u: encodeAwarenessUpdate(awareness, [doc.clientID]) })
    }
  }
  channel.postMessage({ t: 'hello' })
  window.addEventListener('pagehide', () => removeAwarenessStates(awareness, [doc.clientID], 'unload'))
  // Let another open tab answer before deciding the document is new.
  await new Promise((r) => setTimeout(r, 120))
  return { awareness, mode: 'local', state: () => 'local', onState: () => () => {} }
}
