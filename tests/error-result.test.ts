import { describe, it, expect } from 'vitest'
import { errorResult, mockFetch, jsonResponse } from '../src/testing.js'
import { createApi } from '../src/create-api.js'
import { defineRequest } from '../src/define-request.js'
import { ApiError } from '../src/result.js'
import type { ApiErrorKind, Middleware, Result } from '../src/types.js'

// -----------------------------------------------------------------------------
// The real thing: each kind produced by an actual client call, so the builder
// is compared with what liaise returns, not with what the builder's author
// believed it returns.
// -----------------------------------------------------------------------------

type User = { id: string }

async function realError(kind: ApiErrorKind): Promise<Result<User>> {
  const never = () => new Promise<Response>(() => {})
  const routes: Record<ApiErrorKind, Parameters<typeof mockFetch>[0]> = {
    http: { 'GET /api/users/:id': jsonResponse({ message: 'conflict' }, { status: 409 }) },
    parse: { 'GET /api/users/:id': new Response('', { status: 200 }) },
    network: { 'GET /api/users/:id': () => { throw new TypeError('Failed to fetch') } },
    timeout: { 'GET /api/users/:id': never },
    abort: { 'GET /api/users/:id': never },
    middleware: { 'GET /api/users/:id': jsonResponse({ id: '1' }) },
  }
  const mock = mockFetch(routes[kind])
  const throwing: Middleware = async () => { throw new Error('middleware failed') }
  const api = createApi({
    baseUrl: '/api',
    fetch: mock.fetch,
    middleware: kind === 'middleware' ? [throwing] : [],
    requests: { getUser: defineRequest<User>()({ method: 'GET', path: '/users/:id' }) },
  })
  if (kind === 'timeout') return api.getUser({ id: '1' }, { timeout: 5 })
  if (kind === 'abort') {
    const controller = new AbortController()
    const pending = api.getUser({ id: '1' }, { signal: controller.signal })
    controller.abort()
    return pending
  }
  return api.getUser({ id: '1' })
}

/** The parts of an error Result a test would branch on or print. */
function shape(result: Result<unknown>) {
  const error = result.error!
  const body = error.body
  return {
    isApiError: error instanceof ApiError,
    kind: error.kind,
    status: error.status,
    statusText: error.statusText,
    hasResponse: result.response !== null,
    responseStatus: result.response?.status ?? null,
    bodyIsError: body instanceof Error,
    bodyName: body instanceof Error ? body.name : null,
    requestKeys: Object.keys(error.request).sort(),
  }
}

describe('errorResult({ kind }) matches what liaise returns', () => {
  const kinds: ApiErrorKind[] = ['http', 'parse', 'network', 'timeout', 'abort', 'middleware']

  for (const kind of kinds) {
    it(`'${kind}'`, async () => {
      const real = shape(await realError(kind))
      const built = shape(errorResult(kind === 'http' ? { kind, status: 409 } : { kind }))
      // Bodies differ by design for http (the server's JSON vs null); compare
      // only whether each is an Error, which is what matters for these kinds.
      expect(built).toEqual(real)
    })
  }

  it('the abort and timeout default bodies are plain Errors, not DOMExceptions', () => {
    for (const kind of ['timeout', 'abort'] as const) {
      const body = errorResult({ kind }).error!.body
      expect(Object.getPrototypeOf(body)).toBe(Error.prototype)
    }
  })

  it('a fresh default body each time', () => {
    expect(errorResult({ kind: 'timeout' }).error!.body).not.toBe(errorResult({ kind: 'timeout' }).error!.body)
  })
})

describe('errorResult({ kind }) options', () => {
  it('passes body, status, statusText, headers and request through', () => {
    const r = errorResult({
      kind: 'http',
      status: 409,
      statusText: 'Conflict',
      body: { current: 'v2' },
      headers: { 'x-trace': 'abc' },
      request: { method: 'PUT', url: '/api/notes', params: { path: 'a.md' }, name: 'saveNote' },
    })
    expect(r.error!.status).toBe(409)
    expect(r.error!.statusText).toBe('Conflict')
    expect(r.error!.body).toEqual({ current: 'v2' })
    expect(r.error!.headers.get('x-trace')).toBe('abc')
    expect(r.error!.request).toEqual({ method: 'PUT', url: '/api/notes', params: { path: 'a.md' }, name: 'saveNote' })
    expect(r.response!.status).toBe(409)
    expect(r.response!.statusText).toBe('Conflict')
  })

  it("defaults: 'http' is 500 with a null body, 'parse' is 200 with ''", () => {
    expect(errorResult({ kind: 'http' }).error).toMatchObject({ status: 500, body: null })
    expect(errorResult({ kind: 'parse' }).error).toMatchObject({ status: 200, body: '' })
  })

  it('request defaults match an error built outside a call', () => {
    expect(errorResult({ kind: 'network' }).error!.request).toEqual({ method: 'GET', url: '', params: {}, name: '' })
  })

  it('operationType reaches error.request when given', () => {
    const r = errorResult({ kind: 'timeout', request: { name: 'saveNote', operationType: 'mutation' } })
    expect(r.error!.request.operationType).toBe('mutation')
  })

  it('stubs a GraphQL error with partialData', () => {
    const errors = [{ message: 'denied' }]
    const r = errorResult({ kind: 'http', status: 200, statusText: 'GraphQL Error', body: errors, partialData: { me: null } })
    expect(r.error).toMatchObject({ kind: 'http', status: 200, statusText: 'GraphQL Error', body: errors, partialData: { me: null } })
  })

  it('builds a declared error the way the client returns one', async () => {
    const save = defineRequest<{ id: string }, { id: string }>()({ method: 'PUT', path: '/notes/:id', errors: { conflict: 409 } })
    const mock = mockFetch({ 'PUT /notes/:id': jsonResponse({ code: 'conflict', payload: { v: 7 } }, { status: 409 }) })
    mock.install()
    const real = await createApi({ baseUrl: 'https://api.test', requests: { save } }).save({ id: 'n1' })
    mock.restore()

    const built = errorResult({ kind: 'http', status: 409, code: 'conflict', payload: { v: 7 } })
    expect(real.error).toMatchObject({ kind: 'http', status: 409, code: 'conflict', payload: { v: 7 } })
    expect(built.error).toMatchObject({ kind: 'http', status: 409, code: 'conflict', payload: { v: 7 }, body: real.error!.body })
    expect(await built.response!.json()).toEqual({ code: 'conflict', payload: { v: 7 } })
  })

  it('has no code key unless one is given', () => {
    const r = errorResult({ kind: 'http', status: 409, body: { code: 'conflict' } })
    expect('code' in r.error!).toBe(false)
    expect('payload' in r.error!).toBe(false)
  })

  it('a given body replaces the default, on every kind', () => {
    const reason = new Error('custom')
    expect(errorResult({ kind: 'abort', body: reason }).error!.body).toBe(reason)
  })

  it('retry() resolves to the same Result', async () => {
    const r = errorResult({ kind: 'timeout' })
    expect(await r.retry()).toBe(r)
  })
})

describe('errorResult(status, body), the positional form', () => {
  it('is unchanged for an ordinary status', () => {
    const r = errorResult(404, { message: 'not found' })
    expect(r.error).toMatchObject({ kind: 'http', status: 404, statusText: '', body: { message: 'not found' } })
    let headerCount = 0
    r.error!.headers.forEach(() => { headerCount++ })
    expect(headerCount).toBe(0)
    expect(r.error!.request).toEqual({ method: 'GET', url: '', params: {}, name: '' })
    expect(r.response!.status).toBe(404)
  })

  it('a left-out body is null', () => {
    expect(errorResult(500).error!.body).toBeNull()
  })

  for (const status of [204, 205, 304]) {
    it(`${status} builds a Response with no body instead of throwing`, async () => {
      expect(() => errorResult(status, { note: 'kept' })).not.toThrow()
      const r = errorResult(status, { note: 'kept' })
      expect(r.response!.status).toBe(status)
      expect(await r.response!.text()).toBe('')
      expect(r.error!.body).toEqual({ note: 'kept' })
    })
  }

  it("0 builds a 'network' error instead of throwing", () => {
    expect(() => errorResult(0)).not.toThrow()
    const r = errorResult(0)
    expect(r.error).toMatchObject({ kind: 'network', status: 0 })
    expect(r.response).toBeNull()
    expect(r.error!.body).toBeInstanceOf(TypeError)
  })

  it('0 keeps a given body', () => {
    expect(() => errorResult(0, 'offline')).not.toThrow()
    expect(errorResult(0, 'offline').error!.body).toBe('offline')
  })
})
