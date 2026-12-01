import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { Engine } from '@xyne-sheets/engine'
import { Formatting, Hidden, Merges, Sizes, View } from '@xyne-sheets/model'
import { Pivots } from '@xyne-sheets/pivot/model'
import { Charts } from '@xyne-sheets/charts/model'
import { Comments } from '@xyne-sheets/comments/model'
import { Protection } from '@xyne-sheets/protect/model'
import { Filters } from '@xyne-sheets/filter/model'
import { ConditionalFormats } from '@xyne-sheets/condfmt/model'
import { Validations } from '@xyne-sheets/validation/model'
import { Presence, Spreadsheet, createWorkbook, initBlank, standardFeatures } from '@xyne-sheets/sheets'
import { instantiateWasmEngine, wasmUrl } from '@xyne-sheets/engine-wasm'
import type { CalcEngine } from '@xyne-sheets/core'
import { connect, type Connection, type ConnectionState } from './connect'

const COLORS = ['#d93025', '#e37400', '#188038', '#1967d2', '#9334e6', '#c5221f', '#007b83', '#b06000']
const ANIMALS = ['Otter', 'Heron', 'Lynx', 'Finch', 'Bison', 'Koala', 'Gecko', 'Raven', 'Tapir', 'Wren']

function identity() {
  const saved = sessionStorage.getItem('xyne-sheets:user')
  if (saved) return JSON.parse(saved) as { name: string; color: string }
  const n = Math.floor(Math.random() * 1e6)
  const user = { name: ANIMALS[n % ANIMALS.length]!, color: COLORS[n % COLORS.length]! }
  sessionStorage.setItem('xyne-sheets:user', JSON.stringify(user))
  return user
}

async function boot() {
  // The document id lives in the URL, so sharing the link shares the sheet.
  const url = new URL(location.href)
  let docId = url.searchParams.get('doc')
  if (!docId || !/^[A-Za-z0-9_-]{1,100}$/.test(docId)) {
    docId = Math.random().toString(36).slice(2, 12)
    url.searchParams.set('doc', docId)
    history.replaceState(null, '', url)
  }

  // The Rust/WebAssembly engine is the default. "?engine=ts" forces the TypeScript one, which is
  // also the fallback if the module cannot be loaded.
  let engine: CalcEngine = new Engine()
  let engineName = 'ts'
  if (url.searchParams.get('engine') !== 'ts') {
    try {
      engine = (await instantiateWasmEngine(fetch(wasmUrl)))()
      engineName = 'wasm'
    } catch (e) {
      console.warn('WebAssembly engine unavailable; using the TypeScript engine.', e)
    }
  }

  const doc = new Y.Doc()
  const wb = createWorkbook(doc, { engine })
  const connection = await connect(doc, docId)
  initBlank(wb)
  const features = standardFeatures()
  const presence = new Presence(wb, connection.awareness)
  const me = identity()
  presence.setUser(me)
  // For debugging and for the end-to-end tests.
  Object.assign(window, {
    __xyneSheets: { wb, doc, presence, docId, engine: engineName, fmt: wb.use(Formatting), sizes: wb.use(Sizes), merges: wb.use(Merges), view: wb.use(View), pivots: wb.use(Pivots), charts: wb.use(Charts), filters: wb.use(Filters), hidden: wb.use(Hidden), condfmt: wb.use(ConditionalFormats), validation: wb.use(Validations), comments: wb.use(Comments), protection: wb.use(Protection) },
  })

  const readOnly = url.searchParams.get('readonly') === '1'
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App doc={doc} docId={docId}>
        {(title, rename) => (
          <Spreadsheet workbook={wb} presence={presence} title={title} onTitleChange={rename} features={features} user={{ id: `${me.name}-${me.color}`, name: me.name }} readOnly={readOnly} status={<Status connection={connection} />} />
        )}
      </App>
    </StrictMode>,
  )
}

/**
 * The document's name is the host's to keep. This host has no file list, so it keeps the name in a map of its
 * own inside the same document: everyone who has the sheet open sees a rename, and it is saved with the sheet.
 */
function App({ doc, docId, children }: { doc: Y.Doc; docId: string; children: (title: string, rename: (title: string) => void) => JSX.Element }) {
  const info = doc.getMap<string>('demo.info')
  const [title, setTitle] = useState(() => info.get('title') ?? docId)
  useEffect(() => {
    const read = () => setTitle(info.get('title') ?? docId)
    info.observe(read)
    read()
    return () => info.unobserve(read)
  }, [info, docId])
  useEffect(() => {
    document.title = `${title} - xyne-sheets`
  }, [title])
  return children(title, (next) => info.set('title', next))
}

const LABEL: Record<ConnectionState, [color: string, text: string, hint: string]> = {
  local: ['#5b6470', 'Local only', 'No server configured. Saved in this browser and shared between its tabs.'],
  connecting: ['#e37400', 'Connecting…', 'Edits are kept locally and will sync.'],
  connected: ['#188038', 'Synced', 'Connected to Y-Sweet.'],
  offline: ['#d93025', 'Offline', 'Edits are saved on this device and will sync when the connection returns.'],
}

function Status({ connection }: { connection: Connection }) {
  const [state, setState] = useState(connection.state())
  useEffect(() => connection.onState(setState), [connection])
  const [color, text, hint] = LABEL[state]
  return (
    <span data-xyne-sheets="status" title={hint} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#5b6470', whiteSpace: 'nowrap' }}>
      <span style={{ width: 8, height: 8, borderRadius: 4, background: color }} />
      {text}
    </span>
  )
}

void boot()
