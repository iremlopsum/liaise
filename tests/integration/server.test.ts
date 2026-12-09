// liaise/server over real HTTP, with real fetch from a liaise client. Two hosts serve the handler: a
// node:http server with a small bridge of our own (IncomingMessage to a web Request, the Response back
// to the socket), and a Hono app on @hono/node-server with Hono middleware in front, mounted both ways
// Hono offers: the app.mount method (deprecated in Hono 4) and hono/mount (the only form in Hono 5).
import http from 'node:http'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { mount as honoMount } from 'hono/mount'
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
    // Outside the base path, the handler answers 404 noRoute.
    const outside = await fetch(`${base}/notes/n1`, { method: 'PUT' })
    expect(outside.status).toBe(404)
    expect(await outside.text()).toBe('{"code":"noRoute"}')
  })

  const honoMounters: [string, (app: Hono, handler: Handler) => void][] = [
    ["app.mount('/api', handler)", (app, handler) => { app.mount('/api', handler) }],
    ["app.all('/api/*', honoMount(handler))", (app, handler) => { app.all('/api/*', honoMount(handler)) }],
  ]
  it.each(honoMounters)("runs under Hono's %s with no basePath, behind Hono middleware", async (_name, mountOn) => {
    const order: string[] = []
    const recorded = [
      implement(saveNote, { input: saveNoteInput }, input => {
        order.push('handler')
        return input.body === 'stale'
          ? { error: { code: 'conflict', payload: { id: input.id, body: 'newer' } } }
          : { data: input }
      }),
    ]
    const app = new Hono()
    app.use(async (c, next) => {
      order.push('hono')
      await next()
      c.header('x-from-hono', 'yes')
    })
    // Hono strips '/api' before the handler sees the request, so liaise gets no basePath.
    mountOn(app, mount(recorded))
    const port = await new Promise<number>(ready => {
      open.push(serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, info => ready(info.port)) as http.Server)
    })
    const base = `http://127.0.0.1:${port}`

    await roundTrip(`${base}/api`)

    // Hono's middleware ran before the handler, and its header reaches the client on liaise's response.
    order.length = 0
    const through = await fetch(`${base}/api/notes/n1`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'hello' }),
    })
    expect(through.status).toBe(200)
    expect(await through.json()).toEqual({ id: 'n1', body: 'hello' })
    expect(order).toEqual(['hono', 'handler'])
    expect(through.headers.get('x-from-hono')).toBe('yes')

    // Inside the prefix, an unknown path is liaise's own 404.
    const inside = await fetch(`${base}/api/nope`, { method: 'PUT' })
    expect(inside.status).toBe(404)
    expect(await inside.text()).toBe('{"code":"noRoute"}')

    // Outside the prefix, the 404 is Hono's.
    const outside = await fetch(`${base}/notes/n1`, { method: 'PUT' })
    expect(outside.status).toBe(404)
    expect(await outside.text()).not.toBe('{"code":"noRoute"}')
  })

  it.each(honoMounters)("moves routes over one at a time under Hono's %s: host routes first, the mount after", async (_name, mountOn) => {
    const app = new Hono()
    // Host middleware on the prefix, above both the host's routes and liaise's.
    app.use('/api/*', async (c, next) => {
      await next()
      c.header('x-prefix', 'yes')
    })
    // A hand-written route that hasn't moved yet, registered before the mount.
    app.get('/api/legacy', c => c.json({ from: 'hono' }))
    mountOn(app, mount(routes))
    const port = await new Promise<number>(ready => {
      open.push(serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, info => ready(info.port)) as http.Server)
    })
    const base = `http://127.0.0.1:${port}`

    // The host's route still answers.
    const legacy = await fetch(`${base}/api/legacy`)
    expect(legacy.status).toBe(200)
    expect(await legacy.json()).toEqual({ from: 'hono' })
    expect(legacy.headers.get('x-prefix')).toBe('yes')

    // A liaise route answers under the same prefix.
    const moved = await fetch(`${base}/api/notes/n1`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'hello' }),
    })
    expect(moved.status).toBe(200)
    expect(await moved.json()).toEqual({ id: 'n1', body: 'hello' })
    expect(moved.headers.get('x-prefix')).toBe('yes')

    // Any other path under the prefix is liaise's to answer.
    const unknown = await fetch(`${base}/api/nope`)
    expect(unknown.status).toBe(404)
    expect(await unknown.text()).toBe('{"code":"noRoute"}')

    // So is the host route's path under a method the host doesn't register: Hono passes it on.
    const wrongMethod = await fetch(`${base}/api/legacy`, { method: 'DELETE' })
    expect(wrongMethod.status).toBe(404)
    expect(await wrongMethod.text()).toBe('{"code":"noRoute"}')
  })

  it('answers 405 with Allow over the wire', async () => {
    const base = await listen(mount(routes))
    const res = await fetch(`${base}/notes/n1`, { method: 'DELETE' })
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('PUT')
  })
})
