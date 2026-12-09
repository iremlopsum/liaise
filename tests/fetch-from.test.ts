import { describe, it, expect } from 'vitest'
import { z } from 'zod/v4'
import { createApi, defineRequest } from 'liaise'
import { implement, mount } from 'liaise/server'
import { fetchFrom } from 'liaise/testing'

type Note = { id: string; body: string }
const saveNote = defineRequest<Note, { id: string; body: string }>()({
  method: 'PUT', path: '/notes/:id', errors: { conflict: 409 },
})
const saveNoteChecked = defineRequest<Note, { id: string; body: string }>()({
  method: 'PUT', path: '/notes/:id', errors: { conflict: 409, invalid: 400 },
})
const saveNoteInput = z.object({ id: z.string(), body: z.string() })

const routes = [
  implement(saveNote, { input: saveNoteInput }, input =>
    input.body === 'stale' ? { error: { code: 'conflict', payload: { id: input.id, body: 'newer' } } } : { data: input }),
]
const handler = mount(routes)

const clientFor = (fetch: ReturnType<typeof fetchFrom>) =>
  createApi({ baseUrl: 'https://api.test', fetch, requests: { saveNote } })

describe('fetchFrom', () => {
  it('runs a client call through the mounted handler and returns its data', async () => {
    const { data, error } = await clientFor(fetchFrom(handler)).saveNote({ id: 'n1', body: 'hello' })
    expect(error).toBeNull()
    expect(data).toEqual({ id: 'n1', body: 'hello' })
  })

  it('hands a declared error to the client as code and payload', async () => {
    const { error } = await clientFor(fetchFrom(handler)).saveNote({ id: 'n1', body: 'stale' })
    expect(error).toMatchObject({ kind: 'http', status: 409, code: 'conflict', payload: { id: 'n1', body: 'newer' } })
  })

  it('arrives as an ordinary http 400 when the definition does not declare invalid', async () => {
    const { error } = await clientFor(fetchFrom(handler)).saveNote({ id: 'n1', body: 5 as unknown as string })
    expect(error).toMatchObject({ kind: 'http', status: 400, body: { code: 'invalid' } })
    expect('code' in error!).toBe(false)
  })

  it("arrives as code 'invalid' with its issues when the definition declares invalid: 400", async () => {
    const api = createApi({ baseUrl: 'https://api.test', fetch: fetchFrom(handler), requests: { saveNote: saveNoteChecked } })
    const { error } = await api.saveNote({ id: 'n1', body: 5 as unknown as string })
    expect(error).toMatchObject({ kind: 'http', status: 400, code: 'invalid' })
    expect((error!.payload as { issues: unknown[] }).issues.length).toBeGreaterThan(0)
  })

  it('gives the handler the real method, URL, headers and body', async () => {
    let seen: globalThis.Request | undefined
    const fetch = fetchFrom(async request => { seen = request; return new Response('{}') })
    await clientFor(fetch).saveNote({ id: 'n 1', body: 'hi' })
    expect(seen!.method).toBe('PUT')
    expect(seen!.url).toBe('https://api.test/notes/n%201')
    expect(seen!.headers.get('content-type')).toContain('application/json')
    expect(await seen!.json()).toEqual({ body: 'hi' })
  })

  it('resolves a relative URL against a placeholder origin', async () => {
    let url: string | undefined
    const fetch = fetchFrom(async request => { url = request.url; return new Response('{}') })
    await createApi({ baseUrl: '/api', fetch, requests: { saveNote } }).saveNote({ id: 'n1', body: 'x' })
    expect(new URL(url!).pathname).toBe('/api/notes/n1')
  })

  it('sends a stream body, with duplex set for the handler', async () => {
    let received = ''
    const fetch = fetchFrom(async request => { received = await request.text(); return new Response('{}') })
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('streamed')); controller.close() },
    })
    await fetch('https://api.test/upload', { method: 'POST', body: stream })
    expect(received).toBe('streamed')
  })

  it('reaches the handler as a 415 when a FormData upload hits a JSON route', async () => {
    // implement() refuses a FormData params type, so client and server get two definitions of one route
    const serverSide = defineRequest<Note, { body: string }>()({ method: 'PUT', path: '/notes/upload' })
    const clientSide = defineRequest<Note, FormData>()({ method: 'PUT', path: '/notes/upload', errors: { unsupported: 415 } })
    const upload = mount([implement(serverSide, { input: z.object({ body: z.string() }) }, input => ({ data: { id: 'u', body: input.body } }))])
    const api = createApi({ baseUrl: 'https://api.test', fetch: fetchFrom(upload), requests: { upload: clientSide } })
    const form = new FormData()
    form.append('body', 'hello')
    const { error } = await api.upload(form)
    expect(error).toMatchObject({ kind: 'http', status: 415, code: 'unsupported' })
  })

  it('makes the fetch reject when the handler rejects, which the client reports as a network error', async () => {
    const fetch = fetchFrom(async () => { throw new Error('boom') })
    const { error } = await clientFor(fetch).saveNote({ id: 'n1', body: 'x' })
    expect(error).toMatchObject({ kind: 'network' })
  })

  it('makes the fetch reject when the handler throws synchronously', async () => {
    const fetch = fetchFrom((() => { throw new Error('boom') }) as never)
    await expect(fetch('https://api.test/x', { method: 'GET' })).rejects.toThrow('boom')
  })
})
