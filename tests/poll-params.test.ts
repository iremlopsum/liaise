// poll and pollUntil with params as a function of the last success (#31): a
// cursor that moves forward with each answer.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApi, createGraphQL, defineRequest, Operation, gql, poll, pollUntil } from '../src/index.js'
import { mockFetch, jsonResponse } from '../src/testing.js'
import type { Middleware, Result } from '../src/index.js'

type Feed = { latest: number }
let mock: ReturnType<typeof mockFetch>

/** GET /changes answers { latest: n } for the nth request; `fail` lists the requests that get a 500. */
function client(fail: number[] = []) {
  let served = 0
  mock = mockFetch({
    'GET /changes': () => {
      served++
      return fail.includes(served) ? jsonResponse({}, { status: 500 }) : jsonResponse({ latest: served * 10 })
    },
  })
  mock.install()
  const changes = defineRequest<Feed, { since?: number }>()({ method: 'GET', path: '/changes' })
  return createApi({ baseUrl: 'https://api.test', requests: { changes } })
}
const sinces = () => mock.calls.map(c => new URL(c.url).searchParams.get('since'))
const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { mock?.restore(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('poll: params as a function', () => {
  it('is called before each request with the last success, undefined before the first', async () => {
    const api = client()
    const params = vi.fn((last: Result<Feed> | undefined) => (last ? { since: last.data!.latest } : {}))
    const stop = poll(api.changes, params, () => {}, { every: 1000 })
    await flush()
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)
    stop()
    expect(sinces()).toEqual([null, '10', '20'])
    expect(params.mock.calls[0][0]).toBeUndefined()
    expect(params.mock.calls[1][0]?.data).toEqual({ latest: 10 })
  })

  it('keeps the cursor where it was after a failure', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const api = client([2])
    const stop = poll(api.changes, last => ({ since: last?.data.latest ?? 0 }), () => {}, { every: 1000 })
    await flush()
    await vi.advanceTimersByTimeAsync(1000) // the 500
    await vi.advanceTimersByTimeAsync(1000) // backoff with random 0 waits `every`
    stop()
    expect(sinces()).toEqual(['0', '10', '10'])
  })

  it('turns a throw into a middleware error with nothing sent, reports it, and goes on polling', async () => {
    const api = client()
    const boom = new Error('no cursor')
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
    let calls = 0
    const seen: Result<Feed>[] = []
    const stop = poll(api.changes, () => { if (++calls === 1) throw boom; return {} }, r => seen.push(r), { every: 1000, maxEvery: 1000 })
    await flush()
    expect(seen[0].error?.kind).toBe('middleware')
    expect(seen[0].error?.body).toBe(boom)
    expect(mock.calls).toHaveLength(0)
    expect(reported).toHaveBeenCalledTimes(1)
    expect(reported.mock.calls[0][0]).toBe('[liaise] poll: the params function failed:')
    await vi.advanceTimersByTimeAsync(1000)
    stop()
    expect(seen[1].error).toBeNull()
    expect(mock.calls).toHaveLength(1)
  })

  it("turns a return that isn't an object into a middleware error", async () => {
    const api = client()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const seen: Result<Feed>[] = []
    const stop = poll(api.changes, (() => null) as unknown as () => { since?: number }, r => seen.push(r), { every: 1000 })
    await flush()
    stop()
    expect(seen[0].error?.kind).toBe('middleware')
    expect(seen[0].error?.body).toBeInstanceOf(TypeError)
    expect(mock.calls).toHaveLength(0)
  })

  it('gives each caller with a function a poll of its own, even where polls are shared', async () => {
    vi.stubGlobal('window', globalThis)
    const api = client()
    const params = () => ({})
    const stopA = poll(api.changes, params, () => {}, { every: 1000 })
    const stopB = poll(api.changes, params, () => {}, { every: 1000 })
    await flush()
    stopA(); stopB()
    expect(mock.calls).toHaveLength(2)
  })

  it('works with a GraphQL operation', async () => {
    let n = 0
    mock = mockFetch({ 'POST /graphql': () => jsonResponse({ data: { changes: { latest: ++n * 10 } } }) })
    mock.install()
    const changes = new Operation<{ since: number }, { changes: Feed }>({ operation: gql`query C($since: Int!) { changes(since: $since) { latest } }` })
    const graph = createGraphQL({ endpoint: 'https://api.test/graphql', operations: { changes } })
    const stop = poll(graph.changes, last => ({ since: last?.data.changes.latest ?? 0 }), () => {}, { every: 1000 })
    await flush()
    await vi.advanceTimersByTimeAsync(1000)
    stop()
    expect(mock.calls.map(c => (JSON.parse(c.body as string) as { variables: { since: number } }).variables.since)).toEqual([0, 10])
  })
})

describe('pollUntil: params as a function', () => {
  it("leaves the timeout Result's params on the last request sent when a middleware answers the next attempt", async () => {
    const api = client()
    let answered = 0
    // Answers every attempt after the first itself, so only the first request is sent.
    let first: Result<unknown> | undefined
    const cached: Middleware = async (_ctx, next) => (answered++ ? first! : (first = await next()))
    const done = pollUntil(api.changes, last => ({ since: last?.data.latest ?? 0 }), {
      every: 1000, giveUpAfter: 2500, until: () => false, middleware: [cached],
    })
    await vi.advanceTimersByTimeAsync(2500)
    const result = await done
    expect(mock.calls).toHaveLength(1)
    expect(result.error?.request.url).toBe('https://api.test/changes?since=0')
    expect(result.error?.request.params).toEqual({ since: 0 })
  })


  it('moves the cursor until `until` holds', async () => {
    const api = client()
    const done = pollUntil(api.changes, last => ({ since: last?.data.latest ?? 0 }), { every: 1000, until: r => r.data.latest >= 30 })
    await vi.advanceTimersByTimeAsync(3000)
    expect((await done).data).toEqual({ latest: 30 })
    expect(sinces()).toEqual(['0', '10', '20'])
  })

  it('ends with the middleware error when the function throws', async () => {
    const api = client()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const boom = new Error('no cursor')
    const result = await pollUntil(api.changes, () => { throw boom }, { every: 1000, until: () => true })
    expect(result.error?.kind).toBe('middleware')
    expect(result.error?.body).toBe(boom)
    expect(mock.calls).toHaveLength(0)
  })

  it("puts the last request's params on its own timeout Result", async () => {
    const api = client()
    const done = pollUntil(api.changes, last => ({ since: last?.data.latest ?? 0 }), { every: 1000, giveUpAfter: 1500, until: () => false })
    await vi.advanceTimersByTimeAsync(1500)
    const result = await done
    expect(result.error?.kind).toBe('timeout')
    expect(result.error?.request.params).toEqual({ since: 10 })
  })
})
