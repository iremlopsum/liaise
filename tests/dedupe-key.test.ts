// dedupe with a key function (#29): a call cancels only the in-flight call of
// the same endpoint with the same key, on both clients.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApi, createGraphQL, defineRequest, Operation, Request, gql, poll, withHeaders } from '../src/index.js'
import type { Middleware } from '../src/index.js'

// A fetch that holds every request until the test resolves it, and rejects
// with an AbortError when the request's signal aborts.
function heldFetch() {
  const calls: { url: string; resolve: () => void; signal: AbortSignal }[] = []
  const fn = vi.fn((url: string, init: RequestInit) => new Promise<Response>((res, rej) => {
    // A call with no dedupe, signal or deadline gets no signal at all.
    const signal = init.signal ?? new AbortController().signal
    signal.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
    calls.push({ url, signal, resolve: () => res(new Response('{"data":{"ok":1}}', { status: 200 })) })
  }))
  return { fn, calls }
}

const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

let f: ReturnType<typeof heldFetch>
beforeEach(() => { f = heldFetch(); vi.stubGlobal('fetch', f.fn) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const cards = (dedupe: (params: { column_key: string | number; cursor?: string }) => string | number) =>
  defineRequest<unknown, { cursor?: string }>()({ method: 'GET', path: '/columns/:column_key/cards', dedupe })

describe('dedupe by key: REST', () => {
  it('cancels a call with the same key and leaves other keys running', async () => {
    const api = createApi({ baseUrl: 'https://api.test', requests: { cards: cards(p => p.column_key) } })
    const a1 = api.cards({ column_key: 'a' })
    const b = api.cards({ column_key: 'b' })
    await tick()
    const a2 = api.cards({ column_key: 'a', cursor: '2' })
    await tick()

    expect(f.calls.map(c => c.signal.aborted)).toEqual([true, false, false])
    f.calls[1].resolve(); f.calls[2].resolve()
    expect((await a1).error?.kind).toBe('abort')
    expect((await b).error).toBeNull()
    expect((await a2).error).toBeNull()
  })

  it('treats a number key and the same digits as a string as one key', async () => {
    const byId = defineRequest<unknown, { id: number | string }>()({ method: 'GET', path: '/jobs', dedupe: p => p.id })
    const api = createApi({ baseUrl: 'https://api.test', requests: { byId } })
    const first = api.byId({ id: 7 })
    await tick()
    api.byId({ id: '7' })
    await tick()
    expect((await first).error?.kind).toBe('abort')
    f.calls[1].resolve()
  })

  it("passes the call's own params to the key function, before any middleware", async () => {
    const key = vi.fn((p: { column_key: string | number }) => p.column_key)
    const rewrite: Middleware = (ctx, next) => {
      ctx.request.params = { column_key: 'rewritten' }
      return next()
    }
    const api = createApi({ baseUrl: 'https://api.test', middleware: [rewrite], requests: { cards: cards(key) } })
    const params = { column_key: 'a' }
    const call = api.cards(params)
    await tick()
    expect(key).toHaveBeenCalledTimes(1)
    expect(key.mock.calls[0][0]).toBe(params)
    f.calls[0].resolve()
    await call
  })

  it('computes the key again on result.retry()', async () => {
    const key = vi.fn((p: { column_key: string | number }) => p.column_key)
    const api = createApi({ baseUrl: 'https://api.test', requests: { cards: cards(key) } })
    const first = api.cards({ column_key: 'a' })
    await tick()
    f.calls[0].resolve()
    const again = (await first).retry()
    await tick()
    f.calls[1].resolve()
    await again
    expect(key).toHaveBeenCalledTimes(2)
  })

  it('turns a key function that throws into a network error, reported once, with no request sent', async () => {
    const boom = new Error('no column')
    const onError = vi.fn()
    // Answers at once, so a key function that isn't called fails the assertions, not the timeout.
    const answer = vi.fn(async () => new Response('{"data":{"ok":1}}', { status: 200 }))
    vi.stubGlobal('fetch', answer)
    const api = createApi({
      baseUrl: 'https://api.test',
      onError,
      requests: { cards: cards(() => { throw boom }) },
    })
    const result = await api.cards({ column_key: 'a' })
    expect(result.error?.kind).toBe('network')
    expect(result.error?.body).toBe(boom)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(answer).not.toHaveBeenCalled()
  })

  it("never calls the key function through a copy made with { dedupe: false }", async () => {
    const key = vi.fn((p: { column_key: string | number }) => p.column_key)
    const api = createApi({ baseUrl: 'https://api.test', requests: { cards: cards(key) } })
    const loose = withHeaders(api, { 'x-a': '1' }, { dedupe: false })
    const first = loose.cards({ column_key: 'a' })
    const second = loose.cards({ column_key: 'a' })
    await tick()
    expect(key).not.toHaveBeenCalled()
    expect(f.calls.map(c => c.signal.aborted)).toEqual([false, false])
    f.calls[0].resolve(); f.calls[1].resolve()
    await Promise.all([first, second])
  })

  it('keeps copies with different headers apart, and copies with the same headers together', async () => {
    const api = createApi({ baseUrl: 'https://api.test', requests: { cards: cards(p => p.column_key) } })
    const alice = withHeaders(api, { cookie: 's=alice' })
    const alice2 = withHeaders(api, { cookie: 's=alice' })
    const original = api.cards({ column_key: 'a' })
    const a1 = alice.cards({ column_key: 'a' })
    await tick()
    const a2 = alice2.cards({ column_key: 'a' })
    await tick()
    expect(f.calls.map(c => c.signal.aborted)).toEqual([false, true, false])
    f.calls[0].resolve(); f.calls[2].resolve()
    await Promise.all([original, a1, a2])
  })

  it('works on a Request built with new', async () => {
    const list = new Request<{ board: string }, unknown>({ method: 'GET', path: '/cards', dedupe: p => p.board })
    const api = createApi({ baseUrl: 'https://api.test', requests: { list } })
    const x = api.list({ board: 'x' })
    const y = api.list({ board: 'y' })
    await tick()
    expect(f.calls.map(c => c.signal.aborted)).toEqual([false, false])
    f.calls[0].resolve(); f.calls[1].resolve()
    await Promise.all([x, y])
  })

  it('still refuses share with a key function at createApi', () => {
    const both = defineRequest()({ method: 'GET', path: '/x', share: true, dedupe: () => 'k' })
    expect(() => createApi({ baseUrl: '', requests: { both } })).toThrow(/share and dedupe/)
  })

  it('lets polls with different keys run without cancelling each other', async () => {
    vi.useFakeTimers()
    try {
      const job = defineRequest<unknown, { id: string }>()({ method: 'GET', path: '/jobs', dedupe: p => p.id })
      const api = createApi({ baseUrl: 'https://api.test', requests: { job } })
      const stopOne = poll(api.job, { id: '1' }, () => {}, { every: 1000 })
      const stopTwo = poll(api.job, { id: '2' }, () => {}, { every: 1000 })
      await vi.advanceTimersByTimeAsync(0)
      expect(f.calls.map(c => c.signal.aborted)).toEqual([false, false])
      stopOne(); stopTwo()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('dedupe by key: GraphQL', () => {
  const endpoint = 'https://api.test/graphql'
  const columnOp = (extra: { share?: boolean } = {}) =>
    new Operation<{ column: string; after?: string }, unknown>({
      operation: gql`query Cards($column: String!) { cards(column: $column) { id } }`,
      dedupe: v => v.column,
      ...extra,
    })

  it('cancels a call with the same key and leaves other keys running', async () => {
    const graph = createGraphQL({ endpoint, operations: { cards: columnOp() } })
    const a1 = graph.cards({ column: 'a' })
    const b = graph.cards({ column: 'b' })
    await tick()
    const a2 = graph.cards({ column: 'a', after: 'x' })
    await tick()
    expect(f.calls.map(c => c.signal.aborted)).toEqual([true, false, false])
    f.calls[1].resolve(); f.calls[2].resolve()
    expect((await a1).error?.kind).toBe('abort')
    expect((await b).error).toBeNull()
    expect((await a2).error).toBeNull()
  })

  it("keeps a split client's query and mutation of one name apart under the same key", async () => {
    const graph = createGraphQL({ endpoint, queries: { cards: columnOp() }, mutations: { cards: columnOp() } })
    const q = graph.query.cards({ column: 'a' })
    const m = graph.mutation.cards({ column: 'a' })
    await tick()
    expect(f.calls.map(c => c.signal.aborted)).toEqual([false, false])
    f.calls[0].resolve(); f.calls[1].resolve()
    await Promise.all([q, m])
  })

  it('turns a key function that throws into a network error, reported once, with no request sent', async () => {
    const boom = new Error('no column')
    const onError = vi.fn()
    // Answers at once, so a key function that isn't called fails the assertions, not the timeout.
    const answer = vi.fn(async () => new Response('{"data":{"ok":1}}', { status: 200 }))
    vi.stubGlobal('fetch', answer)
    const op = new Operation<{ column: string }, unknown>({ operation: gql`query Q { q }`, dedupe: () => { throw boom } })
    const graph = createGraphQL({ endpoint, onError, operations: { op } })
    const result = await graph.op({ column: 'a' })
    expect(result.error?.kind).toBe('network')
    expect(result.error?.body).toBe(boom)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(answer).not.toHaveBeenCalled()
  })

  it('reads the variables the call was made with, before middleware, and again on retry()', async () => {
    const key = vi.fn((v: { column: string }) => v.column)
    const rewrite: Middleware = (ctx, next) => {
      ctx.request.params = { column: 'rewritten' }
      return next()
    }
    const op = new Operation<{ column: string }, unknown>({ operation: gql`query Q { q }`, dedupe: key })
    const graph = createGraphQL({ endpoint, middleware: [rewrite], operations: { op } })
    const variables = { column: 'a' }
    const first = graph.op(variables)
    await tick()
    f.calls[0].resolve()
    const again = (await first).retry()
    await tick()
    f.calls[1].resolve()
    await again
    expect(key).toHaveBeenCalledTimes(2)
    expect(key.mock.calls[0][0]).toBe(variables)
  })

  it('keeps copies apart by headers, and never calls the key through { dedupe: false }', async () => {
    const key = vi.fn((v: { column: string }) => v.column)
    const op = new Operation<{ column: string }, unknown>({ operation: gql`query Q { q }`, dedupe: key })
    const graph = createGraphQL({ endpoint, operations: { op } })
    const alice = withHeaders(graph, { cookie: 's=alice' })
    const alice2 = withHeaders(graph, { cookie: 's=alice' })
    const loose = withHeaders(graph, { cookie: 's=alice' }, { dedupe: false })
    const original = graph.op({ column: 'a' })
    const a1 = alice.op({ column: 'a' })
    await tick()
    const a2 = alice2.op({ column: 'a' })
    const l = loose.op({ column: 'a' })
    await tick()
    expect(f.calls.map(c => c.signal.aborted)).toEqual([false, true, false, false])
    expect(key).toHaveBeenCalledTimes(3)
    f.calls[0].resolve(); f.calls[2].resolve(); f.calls[3].resolve()
    await Promise.all([original, a1, a2, l])
  })

  it('still refuses share with a key function at createGraphQL', () => {
    expect(() => createGraphQL({ endpoint, operations: { cards: columnOp({ share: true }) } })).toThrow(/share and dedupe/)
  })
})
