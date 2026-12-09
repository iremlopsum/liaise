import { describe, it, expect, vi, afterEach } from 'vitest'
import { z } from 'zod/v4'
import { createApi, defineRequest } from 'liaise'
import { implement, mount } from 'liaise/server'
import { fetchFrom } from 'liaise/testing'
import type { HandlerContext, Route } from 'liaise/server'

type Note = { id: string; body: string }
const getNote = defineRequest<Note, { id: string }>()({ method: 'GET', path: '/notes/:id' })
const saveNote = defineRequest<Note, { id: string; body: string }>()({
  method: 'PUT', path: '/notes/:id', errors: { conflict: 409 },
})
const newNote = defineRequest<Note, Record<string, never>>()({ method: 'GET', path: '/notes/new' })
const idInput = z.object({ id: z.string() })
const saveNoteInput = z.object({ id: z.string(), body: z.string() })

const getRoute = implement(getNote, { input: idInput }, input => ({ data: { id: input.id, body: 'by id' } }))
const newRoute = implement(newNote, {}, () => ({ data: { id: 'new', body: 'blank' } }))

const at = (path: string, init?: RequestInit) => new globalThis.Request(`https://api.test${path}`, init)
const put = (path: string, body: unknown) =>
  at(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

afterEach(() => vi.restoreAllMocks())

describe('mount: matching', () => {
  it('runs a full round trip: path param and JSON body in, the handler result out', async () => {
    let seen: { input: unknown; ctx: HandlerContext } | undefined
    const route = implement(saveNote, { input: saveNoteInput }, (input, ctx) => {
      seen = { input, ctx }
      return { data: input }
    })
    const request = put('/notes/n1', { body: 'hello' })
    const res = await mount([route])(request)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: 'n1', body: 'hello' })
    expect(seen!.input).toEqual({ id: 'n1', body: 'hello' })
    expect(seen!.ctx.request).toBe(request)
    expect(seen!.ctx.request.bodyUsed).toBe(true)
    expect(seen!.ctx.signal).toBe(request.signal)
  })

  it('answers 404 noRoute for a path no route has', async () => {
    const res = await mount([getRoute])(at('/users/1'))
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('{"code":"noRoute"}')
  })

  it("answers a route miss with a code a definition's own notFound can't be mistaken for", async () => {
    const getItem = defineRequest<Note, { id: string }>()({ method: 'GET', path: '/items/:id', errors: { notFound: 404 } })
    // The server never mounted getItem: an older build, or a wrong basePath.
    const api = createApi({ baseUrl: 'https://api.test', requests: { getItem }, fetch: fetchFrom(mount([getRoute])) })
    const { error } = await api.getItem({ id: 'i1' })
    expect(error?.code).toBeUndefined()
    expect(error).toMatchObject({ kind: 'http', status: 404, body: { code: 'noRoute' } })
  })

  it("answers 405 with Allow listing the path's methods when only the method differs", async () => {
    const saveRoute = implement(saveNote, { input: saveNoteInput }, input => ({ data: input }))
    const handler = mount([getRoute, saveRoute])
    const res = await handler(at('/notes/n1', { method: 'DELETE' }))
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('GET, PUT')
    expect(await res.text()).toBe('{"code":"methodNotAllowed"}')
  })

  it("answers 405 to HEAD and OPTIONS unless a route declares them", async () => {
    const handler = mount([getRoute])
    for (const method of ['HEAD', 'OPTIONS']) {
      const res = await handler(at('/notes/n1', { method }))
      expect(res.status, method).toBe(405)
      expect(res.headers.get('allow'), method).toBe('GET')
    }
    // HttpMethod has no OPTIONS, but a plain-JS definition can declare one.
    const options = defineRequest<string, Record<string, never>>()({ method: 'OPTIONS' as 'GET', path: '/notes/:id' })
    const optionsRoute = implement(options, {}, () => ({ data: 'ok' }))
    expect((await mount([getRoute, optionsRoute])(at('/notes/n1', { method: 'OPTIONS' }))).status).toBe(200)
  })

  it('strips basePath before matching and answers 404 outside it', async () => {
    for (const basePath of ['/api', '/api/']) {
      const handler = mount([getRoute], { basePath })
      const res = await handler(at('/api/notes/n1'))
      expect(res.status, basePath).toBe(200)
      expect(await res.json()).toEqual({ id: 'n1', body: 'by id' })
      const outside = await handler(at('/notes/n1'))
      expect(outside.status, basePath).toBe(404)
      expect(await outside.text(), basePath).toBe('{"code":"noRoute"}')
      expect((await handler(at('/apinotes/n1'))).status, basePath).toBe(404)
    }
  })

  it('sends a literal segment to the literal route and a token to the token route, in either order', async () => {
    for (const routes of [[newRoute, getRoute], [getRoute, newRoute]]) {
      const handler = mount(routes)
      expect(await (await handler(at('/notes/new'))).json()).toEqual({ id: 'new', body: 'blank' })
      expect(await (await handler(at('/notes/x'))).json()).toEqual({ id: 'x', body: 'by id' })
    }
  })


  it('sends a path two routes match with equal literals to the first registered', async () => {
    const xc = implement(defineRequest<string, { x: string }>()({ method: 'GET', path: '/a/:x/c' }), {}, () => ({ data: 'x/c' }))
    const by = implement(defineRequest<string, { y: string }>()({ method: 'GET', path: '/a/b/:y' }), {}, () => ({ data: 'b/y' }))
    expect(await (await mount([xc, by])(at('/a/b/c'))).json()).toBe('x/c')
    expect(await (await mount([by, xc])(at('/a/b/c'))).json()).toBe('b/y')
  })

  it("leaves the template's own fixed query out of the input, so a strict schema accepts the call", async () => {
    const search = defineRequest<unknown, { q: string }>()({ method: 'GET', path: '/items/search?kind=fast' })
    const route = implement(search, { input: z.strictObject({ q: z.string() }) }, input => ({ data: input }))
    const api = createApi({ baseUrl: 'https://api.test', requests: { search }, fetch: fetchFrom(mount([route])) })
    const { data, error } = await api.search({ q: 'x' })
    expect(error).toBeNull()
    expect(data).toEqual({ q: 'x' })
  })

  it('sends a request to the route with more fixed query pairs when literals tie, in either order', async () => {
    const bulk = defineRequest<string, { items: string[] }>()({ method: 'POST', path: '/items/bulk' })
    const dryRun = defineRequest<string, { items: string[] }>()({ method: 'POST', path: '/items/bulk?dryRun=true' })
    const real = implement(bulk, {}, () => ({ data: 'real' }))
    const dry = implement(dryRun, {}, () => ({ data: 'dry' }))
    for (const routes of [[real, dry], [dry, real]]) {
      const api = createApi({ baseUrl: 'https://api.test', requests: { bulk, dryRun }, fetch: fetchFrom(mount(routes)) })
      const order = routes.map(route => route.path).join(', ')
      expect((await api.dryRun({ items: ['a'] })).data, order).toBe('dry')
      expect((await api.bulk({ items: ['a'] })).data, order).toBe('real')
    }
  })

  it('hands the handler a path value a client sent unchanged, and answers 404 to a malformed escape (RF 1)', async () => {
    const getFile = defineRequest<string, { name: string }>()({ method: 'GET', path: '/files/:name' })
    const handler = mount([implement(getFile, { input: z.object({ name: z.string() }) }, ({ name }) => ({ data: name }))])
    const api = createApi({ baseUrl: 'https://api.test', requests: { getFile }, fetch: fetchFrom(handler) })
    expect((await api.getFile({ name: 'a/b c?%' })).data).toBe('a/b c?%')
    const malformed = await handler(at('/files/%E0%A4%A'))
    expect(malformed.status).toBe(404)
    expect(await malformed.text()).toBe('{"code":"noRoute"}')
  })

  it('answers 415 to a bytes body with no Content-Type (RF 2)', async () => {
    const handler = vi.fn(() => ({ data: { id: 'n1', body: 'hi' } }))
    const request = at('/notes/n1', { method: 'PUT', body: new TextEncoder().encode('{"body":"hi"}') })
    expect(request.headers.get('content-type')).toBeNull()
    const res = await mount([implement(saveNote, {}, handler)])(request)
    expect(res.status).toBe(415)
    expect(await res.text()).toBe('{"code":"unsupported"}')
    expect(handler).not.toHaveBeenCalled()
  })

  it('sends each Set-Cookie value a handler returns as a header of its own', async () => {
    const appended = new Headers()
    appended.append('set-cookie', 'a=1')
    appended.append('set-cookie', 'b=2')
    const pairs: [string, string][] = [['set-cookie', 'a=1'], ['set-cookie', 'b=2']]
    for (const headers of [appended, pairs]) {
      const route = implement(getNote, { input: idInput }, ({ id }) => ({ data: { id, body: '' }, headers }))
      const res = await mount([route])(at('/notes/n1'))
      expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    }
  })
})

describe("mount: a handler returns the client's own result shape", () => {
  // An app's core Result, the shape liaise's client returns: the other side is always null.
  type Ok<T> = { data: T; error: null }
  type Fail<C extends string = string, P = unknown> = { data: null; error: { code: C; payload?: P } }
  type Result<T, C extends string = string, P = unknown> = Ok<T> | Fail<C, P>
  const ok = <T>(data: T): Ok<T> => ({ data, error: null })
  const fail = <C extends string, P>(code: C, payload?: P): Fail<C, P> => ({ data: null, error: { code, payload } })

  const save = (input: { id: string; body: string }): Result<Note, 'conflict', Note> =>
    input.body === 'stale' ? fail('conflict', { id: input.id, body: 'newer' }) : ok(input)
  const api = createApi({
    baseUrl: 'https://api.test',
    requests: { saveNote },
    fetch: fetchFrom(mount([implement(saveNote, { input: saveNoteInput }, save)])),
  })

  it('gives the client data for ok(value)', async () => {
    const { data, error } = await api.saveNote({ id: 'n1', body: 'hello' })
    expect(error).toBeNull()
    expect(data).toEqual({ id: 'n1', body: 'hello' })
  })

  it("gives the client the declared code and payload for fail('conflict', payload)", async () => {
    const { data, error } = await api.saveNote({ id: 'n1', body: 'stale' })
    expect(data).toBeNull()
    expect(error).toMatchObject({ kind: 'http', status: 409, code: 'conflict', payload: { id: 'n1', body: 'newer' } })
  })
})

describe('mount: construction', () => {
  it('throws a TypeError naming both routes when two have the same method and template', () => {
    const other = defineRequest<Note, { noteId: string }>()({ method: 'GET', path: '/notes/:noteId' })
    const twin = implement(other, {}, () => ({ data: { id: '1', body: '' } }))
    expect(() => mount([getRoute, twin])).toThrow(TypeError)
    expect(() => mount([getRoute, twin])).toThrow(/GET \/notes\/:id.*GET \/notes\/:noteId/)
  })

  it('throws for two routes whose fixed query pairs differ only in order', () => {
    const xy = implement(defineRequest<string>()({ method: 'GET', path: '/items?x=1&y=2' }), {}, () => ({ data: 'xy' }))
    const yx = implement(defineRequest<string>()({ method: 'GET', path: '/items?y=2&x=1' }), {}, () => ({ data: 'yx' }))
    expect(() => mount([xy, yx])).toThrow(/GET \/items\?x=1&y=2.*GET \/items\?y=2&x=1/)
  })

  it('throws a TypeError for a value that is not a route from implement()', () => {
    const plain = { method: 'GET', path: '/x' } as Route
    expect(() => mount([getRoute, plain])).toThrow(TypeError)
    expect(() => mount([getRoute, plain])).toThrow(/routes\[1\].*implement\(\)/)
    expect(() => mount([{ ...getRoute }])).toThrow(TypeError)
    expect(() => mount([null as unknown as Route])).toThrow(TypeError)
  })

  it('throws a TypeError for routes that are not an array and a basePath that is not a string', () => {
    expect(() => mount(getRoute as unknown as Route[])).toThrow(TypeError)
    expect(() => mount([getRoute], { basePath: 42 as unknown as string })).toThrow(TypeError)
  })

  it("throws a TypeError for a route whose definition implement() couldn't read", () => {
    const broken = (implement as unknown as (...a: unknown[]) => Route)({}, {}, () => ({}))
    expect(() => mount([broken])).toThrow(TypeError)
    expect(() => mount([broken])).toThrow(/routes\[0\]/)
  })
})

describe('mount: failures and onError', () => {
  const internal = async (res: Response) => {
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('{"code":"internal"}')
  }

  it('answers 500 internal and reports once for a handler that throws, rejects or returns undefined', async () => {
    const boom = new Error('boom')
    const handlers = {
      throws: () => { throw boom },
      rejects: async () => { throw boom },
      undefined: () => undefined,
    }
    for (const [name, handler] of Object.entries(handlers)) {
      const onError = vi.fn()
      const route = implement(getNote, { input: idInput }, handler as never)
      const request = at('/notes/n1')
      await internal(await mount([route], { onError })(request))
      expect(onError, name).toHaveBeenCalledTimes(1)
      const [error, info] = onError.mock.calls[0]
      if (name === 'undefined') expect(error).toMatchObject({ reason: expect.stringContaining('{ data } or { error }') })
      else expect(error, name).toBe(boom)
      expect(info).toEqual({ request, route: { method: 'GET', path: '/notes/:id' } })
    }
  })

  it('reports a non-2xx status, an undeclared code and a payload that fails its schema', async () => {
    const results = [
      { data: { id: '1', body: '' }, status: 302 },
      { error: { code: 'gone' } },
      { error: { code: 'conflict', payload: { current: 'not a number' } } },
    ]
    for (const result of results) {
      const onError = vi.fn()
      const route = implement(saveNote, { input: saveNoteInput, errors: { conflict: z.object({ current: z.number() }) } },
        () => result as never)
      await internal(await mount([route], { onError })(put('/notes/n1', { body: 'x' })))
      expect(onError, JSON.stringify(result)).toHaveBeenCalledTimes(1)
      expect(onError.mock.calls[0][0]).toHaveProperty('reason')
      expect(onError.mock.calls[0][1].route).toEqual({ method: 'PUT', path: '/notes/:id' })
    }
  })

  it('passes onError an Error named ServerFault, with the reason as its message, for a failure mount detects', async () => {
    const cases = [
      { result: { data: { id: '1', body: '' }, error: { code: 'conflict' } }, reason: 'A handler result has both data and error' },
      { result: { error: { code: 'gone' } }, reason: '"gone" is not an error this definition declares' },
      { result: { error: { code: 'conflict', payload: { current: 'x' } } }, reason: 'The payload for "conflict" does not match its schema' },
    ]
    for (const { result, reason } of cases) {
      const onError = vi.fn()
      const route = implement(saveNote, { input: saveNoteInput, errors: { conflict: z.object({ current: z.number() }) } },
        () => result as never)
      await internal(await mount([route], { onError })(put('/notes/n1', { body: 'x' })))
      expect(onError, reason).toHaveBeenCalledTimes(1)
      const [error] = onError.mock.calls[0] as [Error & { cause?: unknown }]
      expect(error, reason).toBeInstanceOf(Error)
      expect(error.message).toBe(reason)
      expect(error.name).toBe('ServerFault')
      expect(String(error)).toContain(reason)
      if (reason.startsWith('The payload')) expect(error.cause).toEqual([expect.objectContaining({ path: ['current'] })])
    }
  })

  it('passes onError what a handler throws, as the same object', async () => {
    const thrown = new TypeError('x')
    const onError = vi.fn()
    const route = implement(getNote, { input: idInput }, () => { throw thrown })
    await internal(await mount([route], { onError })(at('/notes/n1')))
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).toBe(thrown)
  })

  it('answers 500 and reports once for a result whose data or error throws when read', async () => {
    const thrown = (where: string) => () => { throw new Error(where) }
    const results = [
      Object.defineProperty({ data: null }, 'error', { get: thrown('error getter'), enumerable: true }),
      Object.defineProperty({ error: null }, 'data', { get: thrown('data getter'), enumerable: true }),
      // `then` answers, so the handler's await passes the Proxy on to the result reader.
      new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : thrown('get trap')()), has: thrown('has trap') }),
    ]
    for (const result of results) {
      const onError = vi.fn()
      const route = implement(getNote, { input: idInput }, () => result as never)
      await internal(await mount([route], { onError })(at('/notes/n1')))
      expect(onError).toHaveBeenCalledTimes(1)
      const [fault] = onError.mock.calls[0] as [{ reason: string; cause: Error }]
      expect(fault.reason).toBe('A handler result could not be turned into a response')
      expect(fault.cause.message).toMatch(/getter|trap/)
    }
  })

  it('reports the error an input schema throws, with the 500', async () => {
    const thrown = new Error('validator broke')
    const throwing = { '~standard': { version: 1, vendor: 'test', validate: () => { throw thrown } } } as never
    const handler = vi.fn()
    const onError = vi.fn()
    const route = implement(getNote, { input: throwing }, handler)
    await internal(await mount([route], { onError })(at('/notes/n1')))
    expect(handler).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).toBe(thrown)
  })

  it('reports an Error in place of a null or undefined an input schema throws', async () => {
    for (const thrown of [null, undefined]) {
      const throwing = { '~standard': { version: 1, vendor: 'test', validate: () => { throw thrown } } } as never
      const onError = vi.fn()
      await internal(await mount([implement(getNote, { input: throwing }, vi.fn())], { onError })(at('/notes/n1')))
      expect(onError, String(thrown)).toHaveBeenCalledTimes(1)
      expect(onError.mock.calls[0][0], String(thrown)).toBeInstanceOf(Error)
    }
  })

  it('does not report a request the caller got wrong', async () => {
    const onError = vi.fn()
    const route = implement(saveNote, { input: saveNoteInput }, input => ({ data: input }))
    const res = await mount([route], { onError })(put('/notes/n1', { body: 42 }))
    expect(res.status).toBe(400)
    expect(onError).not.toHaveBeenCalled()
  })

  it('swallows an onError that throws or rejects: still the 500, no unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const route = implement(getNote, { input: idInput }, () => { throw new Error('boom') })
      const onErrors = [
        () => { throw new Error('onError broke') },
        async () => { throw new Error('async onError broke') },
      ]
      for (const onError of onErrors) await internal(await mount([route], { onError })(at('/notes/n1')))
      // Unhandled rejections are reported after a macrotask; give them two.
      await new Promise(resolve => setTimeout(resolve, 0))
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('prints nothing without an onError', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const route = implement(getNote, { input: idInput }, () => { throw new Error('boom') })
    await internal(await mount([route])(at('/notes/n1')))
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('settles when the request aborts while the handler awaits', async () => {
    const controller = new AbortController()
    let waiting!: () => void
    const started = new Promise<void>(resolve => { waiting = resolve })
    const route = implement(getNote, { input: idInput }, (_input, ctx) => new Promise((_resolve, reject) => {
      ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason))
      waiting()
    }))
    const onError = vi.fn()
    const pending = mount([route], { onError })(at('/notes/n1', { signal: controller.signal }))
    await started
    controller.abort()
    await internal(await pending)
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('never rejects: a value that is not a Request answers 500, and onError stays silent', async () => {
    const onError = vi.fn()
    const handler = mount([getRoute], { onError }) as (request: unknown) => Promise<Response>
    for (const bad of [undefined, null, {}, { url: 'not a url', method: 'GET' }]) {
      const answer = handler(bad)
      await expect(answer).resolves.toBeInstanceOf(Response)
      await internal(await answer)
    }
    expect(onError).not.toHaveBeenCalled()
  })
})
