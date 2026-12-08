// queueMiddleware (#30): calls with the same key go one at a time, in order.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApi, createGraphQL, defineRequest, Operation, gql } from '../src/index.js'
import { queueMiddleware, retryMiddleware } from '../src/built-in-middleware.js'
import type { Middleware } from '../src/index.js'

// A fetch that holds every request until the test answers it.
function heldFetch() {
  const calls: { url: string; body: unknown; answer: (status?: number) => void; signal: AbortSignal }[] = []
  const fn = vi.fn((url: string, init: RequestInit) => new Promise<Response>((res, rej) => {
    const signal = init.signal ?? new AbortController().signal
    signal.addEventListener('abort', () => rej(signal.reason))
    calls.push({ url, body: init.body, signal, answer: (status = 200) => res(new Response('{"data":{"ok":1}}', { status })) })
  }))
  return { fn, calls }
}

const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const paths = () => f.calls.map(c => new URL(c.url).pathname + new URL(c.url).search)

let f: ReturnType<typeof heldFetch>
beforeEach(() => { f = heldFetch(); vi.stubGlobal('fetch', f.fn) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function board(queue = queueMiddleware()) {
  const move = defineRequest<unknown, { n: number }>()({ method: 'POST', path: '/move', middleware: [queue] })
  const save = defineRequest<unknown, { n: number }>()({ method: 'POST', path: '/save', middleware: [queue] })
  return createApi({ baseUrl: 'https://api.test', requests: { move, save } })
}

describe('queueMiddleware', () => {
  it('sends calls to one endpoint one at a time, in the order they were made', async () => {
    const api = board()
    const a = api.move({ n: 1 }); const b = api.move({ n: 2 }); const c = api.move({ n: 3 })
    await tick()
    expect(f.calls).toHaveLength(1)
    f.calls[0].answer(); await tick()
    expect(f.calls).toHaveLength(2)
    f.calls[1].answer(); await tick()
    f.calls[2].answer()
    await Promise.all([a, b, c])
    expect(f.calls.map(c => c.body)).toEqual(['{"n":1}', '{"n":2}', '{"n":3}'])
  })

  it('gives each endpoint its own line by default', async () => {
    const api = board()
    const a = api.move({ n: 1 }); const b = api.save({ n: 1 })
    await tick()
    expect(paths()).toEqual(['/move', '/save'])
    f.calls[0].answer(); f.calls[1].answer()
    await Promise.all([a, b])
  })

  it('orders calls across endpoints with one key', async () => {
    const api = board(queueMiddleware({ key: () => 'board' }))
    const a = api.move({ n: 1 }); const b = api.save({ n: 1 })
    await tick()
    expect(paths()).toEqual(['/move'])
    f.calls[0].answer(); await tick()
    expect(paths()).toEqual(['/move', '/save'])
    f.calls[1].answer()
    await Promise.all([a, b])
  })

  it("doesn't let a failure block the calls behind it", async () => {
    const api = board()
    const a = api.move({ n: 1 }); const b = api.move({ n: 2 })
    await tick()
    f.calls[0].answer(500); await tick()
    expect(f.calls).toHaveLength(2)
    f.calls[1].answer()
    expect((await a).error?.status).toBe(500)
    expect((await b).error).toBeNull()
  })

  it('lets a call whose signal aborts while it waits leave the line without sending, and the rest keep their order', async () => {
    const api = board()
    const controller = new AbortController()
    const a = api.move({ n: 1 })
    const b = api.move({ n: 2 }, { signal: controller.signal })
    const c = api.move({ n: 3 })
    await tick()
    controller.abort()
    expect((await b).error?.kind).toBe('abort')
    await tick()
    expect(f.calls).toHaveLength(1) // c still waits for a
    f.calls[0].answer(); await tick()
    expect(f.calls.map(x => x.body)).toEqual(['{"n":1}', '{"n":3}'])
    f.calls[1].answer()
    await Promise.all([a, c])
  })

  it("counts the wait against the call's timeout", async () => {
    vi.useFakeTimers()
    const api = board()
    const a = api.move({ n: 1 }) // holds the line
    await vi.advanceTimersByTimeAsync(0)
    const b = api.move({ n: 2 }, { timeout: 500 })
    await vi.advanceTimersByTimeAsync(500)
    expect((await b).error?.kind).toBe('timeout')
    expect(f.calls).toHaveLength(1)
    f.calls[0].answer()
    expect((await a).error).toBeNull()
  })

  it('frees the line when a call ends at its deadline while a middleware below it is stuck', async () => {
    let stuck = true
    // Ignores the signal, like a token refresh that never settles; the backstop ends the call.
    const stall: Middleware = (_ctx, next) => (stuck ? new Promise(() => {}) : next())
    const move = defineRequest<unknown, { n: number }>()({ method: 'POST', path: '/move', middleware: [queueMiddleware(), stall] })
    const api = createApi({ baseUrl: 'https://api.test', requests: { move } })
    const a = api.move({ n: 1 }, { timeout: 20 })
    await tick()
    stuck = false
    const b = api.move({ n: 2 })
    expect((await a).error?.kind).toBe('timeout')
    // Real timers: the deadline is an AbortSignal.timeout, which fake timers don't drive.
    await new Promise(r => setTimeout(r, 20))
    expect(f.calls.map(x => x.body)).toEqual(['{"n":2}'])
    f.calls[0].answer()
    expect((await b).error).toBeNull()
  })

  it('sends result.retry() to the back of the line', async () => {
    const api = board()
    const a = api.move({ n: 1 })
    await tick()
    f.calls[0].answer(500)
    const first = await a
    const b = api.move({ n: 2 })
    await tick()
    const again = first.retry()
    await tick()
    expect(f.calls).toHaveLength(2) // the retry waits for b
    f.calls[1].answer(); await tick()
    expect(f.calls.map(x => x.body)).toEqual(['{"n":1}', '{"n":2}', '{"n":1}'])
    f.calls[2].answer()
    await Promise.all([b, again])
  })

  it('keeps the place for retries when listed above retryMiddleware', async () => {
    vi.useFakeTimers()
    const queue = queueMiddleware()
    const move = defineRequest<unknown, { n: number }>()({
      method: 'POST', path: '/move', middleware: [queue, retryMiddleware({ max: 1, baseDelay: 10, jitter: false })],
    })
    const api = createApi({ baseUrl: 'https://api.test', requests: { move } })
    const a = api.move({ n: 1 }); const b = api.move({ n: 2 })
    await vi.advanceTimersByTimeAsync(0)
    f.calls[0].answer(503)
    await vi.advanceTimersByTimeAsync(10)
    expect(f.calls.map(x => x.body)).toEqual(['{"n":1}', '{"n":1}'])
    f.calls[1].answer(); await vi.advanceTimersByTimeAsync(0)
    expect(f.calls.map(x => x.body)).toEqual(['{"n":1}', '{"n":1}', '{"n":2}'])
    f.calls[2].answer()
    await Promise.all([a, b])
  })

  it('keeps separate lines for separate queueMiddleware() calls', async () => {
    const one = defineRequest()({ method: 'POST', path: '/move', middleware: [queueMiddleware({ key: () => 'k' })] })
    const two = defineRequest()({ method: 'POST', path: '/save', middleware: [queueMiddleware({ key: () => 'k' })] })
    const api = createApi({ baseUrl: 'https://api.test', requests: { one, two } })
    const a = api.one(); const b = api.two()
    await tick()
    expect(f.calls).toHaveLength(2)
    f.calls[0].answer(); f.calls[1].answer()
    await Promise.all([a, b])
  })

  it("keeps a split GraphQL client's query and mutation of one name in separate lines", async () => {
    const queue = queueMiddleware()
    const op = new Operation<Record<string, never>, unknown>({ operation: gql`query Q { q }`, middleware: [queue] })
    const graph = createGraphQL({ endpoint: 'https://api.test/graphql', queries: { cards: op }, mutations: { cards: op } })
    const q = graph.query.cards(); const m = graph.mutation.cards()
    await tick()
    expect(f.calls).toHaveLength(2)
    f.calls[0].answer(); f.calls[1].answer()
    await Promise.all([q, m])
  })

  it("ends a GraphQL call aborted while it waits as 'abort', without sending it", async () => {
    const op = new Operation<{ n: number }, unknown>({ operation: gql`mutation M($n: Int!) { m(n: $n) }`, middleware: [queueMiddleware()] })
    const onError = vi.fn()
    const graph = createGraphQL({ endpoint: 'https://api.test/graphql', onError, mutations: { op } })
    const controller = new AbortController()
    const a = graph.mutation.op({ n: 1 })
    const b = graph.mutation.op({ n: 2 }, { signal: controller.signal })
    await tick()
    controller.abort()
    expect((await b).error?.kind).toBe('abort')
    expect(f.calls).toHaveLength(1)
    expect(onError).not.toHaveBeenCalled()
    f.calls[0].answer()
    await a
  })

  it("fails a call whose key function throws as 'middleware', without blocking the line", async () => {
    let n = 0
    const api = board(queueMiddleware({ key: () => { if (++n === 1) throw new Error('no key'); return 'k' } }))
    const a = api.move({ n: 1 })
    const b = api.move({ n: 2 })
    expect((await a).error?.kind).toBe('middleware')
    await tick()
    expect(f.calls).toHaveLength(1)
    f.calls[0].answer()
    expect((await b).error).toBeNull()
  })

  it('sends a call that skips the queue outside the line', async () => {
    const queue = queueMiddleware()
    const move = defineRequest<unknown, { n: number }>()({ method: 'POST', path: '/move', middleware: [queue] })
    const api = createApi({ baseUrl: 'https://api.test', requests: { move } })
    const a = api.move({ n: 1 }); const b = api.move({ n: 2 }, { skipMiddleware: [queue] })
    await tick()
    expect(f.calls).toHaveLength(2)
    f.calls[0].answer(); f.calls[1].answer()
    await Promise.all([a, b])
  })
})
