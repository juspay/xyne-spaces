import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const repo = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url))

/**
 * Stands in for the host application's backend during development: it trades
 * a document id for a Y-Sweet client token. Point it at a server with
 *   YSWEET_URL=http://127.0.0.1:8080 [YSWEET_TOKEN=...] npm run dev
 * Without YSWEET_URL it answers { mode: "local" } and the app runs local-only.
 */
function ysweetAuth(): Plugin {
  return {
    name: 'ysweet-auth',
    configureServer(server) {
      // The server in this repository asks the backend whether a user may still access a document,
      // at connect time and periodically after. A real backend checks its permissions here.
      server.middlewares.use('/api/ysweet/validate', (req, res) => {
        const expected = process.env.YSWEET_TOKEN
        const ok = !expected || req.headers.authorization === `Bearer ${expected}`
        res.statusCode = ok ? 200 : 401
        res.end(ok ? '{"ok":true}' : '{"ok":false}')
      })
      server.middlewares.use('/api/ysweet-auth', async (req, res) => {
        const base = process.env.YSWEET_URL?.replace(/\/$/, '')
        const send = (status: number, body: unknown) => {
          res.statusCode = status
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify(body))
        }
        if (!base) return send(200, { mode: 'local' })
        try {
          let raw = ''
          for await (const chunk of req) raw += chunk
          const docId = String(JSON.parse(raw || '{}').docId ?? '')
          if (!/^[A-Za-z0-9_-]{1,100}$/.test(docId)) return send(400, { error: 'Invalid docId' })
          const headers: Record<string, string> = { 'content-type': 'application/json' }
          if (process.env.YSWEET_TOKEN) headers.authorization = `Bearer ${process.env.YSWEET_TOKEN}`
          // A real backend checks here that the signed-in user may open this document.
          const created = await fetch(`${base}/doc/new`, { method: 'POST', headers, body: JSON.stringify({ docId }) })
          if (!created.ok) return send(502, { error: `Y-Sweet refused to create the document (${created.status})` })
          // This repository's server wants a userId and hands sockets single-use tickets; the upstream server ignores both.
          const auth = await fetch(`${base}/doc/${docId}/auth`, { method: 'POST', headers, body: JSON.stringify({ authorization: 'full', userId: process.env.YSWEET_USER ?? 'dev-user', ticket: true }) })
          if (!auth.ok) return send(502, { error: `Y-Sweet refused to authorise (${auth.status})` })
          send(200, await auth.json())
        } catch (e) {
          send(502, { error: `Cannot reach Y-Sweet at ${base}: ${e instanceof Error ? e.message : e}` })
        }
      })
    },
  }
}

const localClient = process.env.YSWEET_CLIENT !== 'npm' && existsSync(repo('js-pkg/client/src/main.ts'))

export default defineConfig({
  plugins: [react(), ysweetAuth()],
  resolve: {
    // Inside the y-sweet repository, use its own client source (it can carry protocol changes the
    // published package lacks). Anywhere else, the published @y-sweet/client from node_modules is used.
    alias: localClient
      ? {
          '@y-sweet/client': repo('js-pkg/client/src/main.ts'),
          '@y-sweet/sdk': repo('js-pkg/sdk/src/main.ts'),
        }
      : {},
    dedupe: ['yjs', 'lib0', 'y-protocols'],
  },
  server: { port: Number(process.env.PORT ?? 5199), strictPort: true, fs: { allow: [localClient ? repo('') : fileURLToPath(new URL('../..', import.meta.url))] } },
})
