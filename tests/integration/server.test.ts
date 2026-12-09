// liaise/server over real HTTP. A node:http server runs a small bridge (IncomingMessage to a web
// Request, the handler's Response back to the socket), and the client uses real fetch.
// Hono itself is not exercised: the third case only simulates what its app.mount('/api', handler) does.
import http from 'node:http'
import { describe, it, expect, afterEach } from 'vitest'
import { z } from 'zod/v4'
import { createApi } from '../../src/create-api.js'
import { defineRequest } from '../../src/define-request.js'
import { implement, mount } from '../../src/server.js'

type Note = { id: string; body: string }
const saveNote = defineRequest<Note, { id: string; body: string }>()({
  method: 'PUT', path: '/notes/:id', errors: { conflict: 409, invalid: 400 },
})
const saveNoteInput = z.object({ id: z.string(), body: z.string() })
const routes = [
  implement(saveNote, { input: saveNoteInput }, input =>
    input.body === 'stale'
      ? { error: { code: 'conflict', payload: { id: input.id, body: 'newer' } } }
      : { data: input }),
]

type Handler = (request: globalThis.Request) => Promise<Response>
const open: http.Server[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map(server => new Promise<void>(done => {
    server.closeAllConnections()
    server.close(() => done())
  })))
})

/** Serves a handler on a random port; the bridge is all a host adapter does. */
async function listen(handler: Handler): Promise<string> {
  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        const headers = new Headers()
        for (const [name, value] of Object.entries(req.headers)) {
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
        }
        const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
        const request = new globalThis.Request(`http://${req.headers.host}${req.url}`, {
          method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined,
        })
        const response = await handler(request)
        const out: Record<string, string> = {}
        response.headers.forEach((value, name) => { out[name] = value })
        res.writeHead(response.status, out)
        res.end(Buffer.from(await response.arrayBuffer()))
      } catch {
        res.writeHead(500)
        res.end()
      }
    })()
  })
  open.push(server)
  await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready))
  const { port } = server.address() as { port: number }
  return `http://127.0.0.1:${port}`
}

const clientAt = (baseUrl: string) => createApi({ baseUrl, requests: { saveNote } })

async function roundTrip(baseUrl: string) {
  const api = clientAt(baseUrl)
  const ok = await api.saveNote({ id: 'n1', body: 'hello' })
  expect(ok.error).toBeNull()
  expect(ok.data).toEqual({ id: 'n1', body: 'hello' })

  const conflict = await api.saveNote({ id: 'n1', body: 'stale' })
  expect(conflict.error).toMatchObject({ kind: 'http', status: 409, code: 'conflict', payload: { id: 'n1', body: 'newer' } })

  const invalid = await api.saveNote({ id: 'n1', body: 5 as unknown as string })
  expect(invalid.error).toMatchObject({ kind: 'http', status: 400, code: 'invalid' })
}

describe('liaise/server over HTTP', () => {
  it('serves a mounted handler on a real port: data, a declared error and an invalid input', async () => {
    await roundTrip(await listen(mount(routes)))
  })

  it('serves under basePath when the host passes full URLs', async () => {
    const base = await listen(mount(routes, { basePath: '/api' }))
    await roundTrip(`${base}/api`)
    // Outside the base path, the handler answers 404 notFound.
    const outside = await fetch(`${base}/notes/n1`, { method: 'PUT' })
    expect(outside.status).toBe(404)
    expect(await outside.text()).toBe('{"code":"notFound"}')
  })

  it("works like Hono's app.mount('/api', handler), simulated: the host strips the prefix, no basePath", async () => {
    const handler = mount(routes)
    const base = await listen(request => {
      const url = new URL(request.url)
      if (!url.pathname.startsWith('/api/')) return Promise.resolve(new Response('host 404', { status: 404 }))
      url.pathname = url.pathname.slice('/api'.length)
      return handler(new globalThis.Request(url, request))
    })
    await roundTrip(`${base}/api`)
  })

  it('answers 405 with Allow over the wire', async () => {
    const base = await listen(mount(routes))
    const res = await fetch(`${base}/notes/n1`, { method: 'DELETE' })
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('PUT')
  })
})
