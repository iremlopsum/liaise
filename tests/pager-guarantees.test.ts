// The pager behaviors its docs promise since 5.5.0 piece 4: state changes before a
// move returns, refresh vs move while loading, stopping silently, the endpoint's
// cacheMiddleware under refresh(), and the Results the pager builds itself.
import { describe, it, expect } from 'vitest'
import { createPager } from '../src/pager.js'
import type { CursorPagerOptions, NumberedPagerOptions } from '../src/pager.js'
import { ApiError, createNetworkErrorResult } from '../src/result.js'
import { jsonResponse, mockFetch, successResult } from '../src/testing.js'
import { createApi } from '../src/create-api.js'
import { defineRequest } from '../src/define-request.js'
import { cacheMiddleware } from '../src/built-in-middleware.js'
import type { CallOptions, Result } from '../src/types.js'

type P = { offset: number; limit: number }
type D = { items: number[]; totalCount: number }

const pageOf = (p: P) => p.offset / p.limit + 1

/** An endpoint whose calls wait for the test; with `honour`, it resolves an abort Result on its signal. */
function fake({ honour = true } = {}) {
  const calls: { params: P; resolve: (r: Result<D>) => void }[] = []
  const endpoint = (params: P, options?: CallOptions): Promise<Result<D>> =>
    new Promise(resolve => {
      calls.push({ params, resolve })
      const signal = options?.signal
      if (honour && signal) {
        const abort = () => {
          const error = new ApiError({ kind: 'abort', status: 0, statusText: '', body: signal.reason, headers: new Headers(), request: { method: 'GET', url: '/items', params, name: 'list' } })
          const result: Result<D> = createNetworkErrorResult<D>(error, async () => result)
          resolve(result)
        }
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      }
    })
  const release = (i: number) => calls[i]!.resolve(successResult<D>({ items: [pageOf(calls[i]!.params)], totalCount: 100 }))
  return { endpoint, calls, release }
}

const base: P = { offset: 0, limit: 25 }
const numbered: NumberedPagerOptions<P, D> = {
  toParams: (n, p) => ({ ...p, offset: (n - 1) * p.limit }),
  pageCount: r => Math.ceil(r.data.totalCount / 25),
}
const cursor: CursorPagerOptions<P, D> = {
  next: (r, p) => (r.data.items[0]! < 4 ? { ...p, offset: p.offset + p.limit } : null),
}

describe('a move changes state before it returns', () => {
  it('numbered: a fetch sets loading and target before goTo returns; a cache hit shows the page at once', async () => {
    const f = fake()
    const pager = createPager(f.endpoint, base, numbered)
    const first = pager.load(); f.release(0); await first
    const second = pager.goTo(2)
    expect(pager.state).toMatchObject({ loading: true, target: 2, page: 1 })
    f.release(1); await second
    const back = pager.goTo(1)
    expect(pager.state).toMatchObject({ loading: false, target: null, page: 1 })
    expect(f.calls).toHaveLength(2)
    await back
  })

  it('cursor: the same for next() and a goTo to a page already shown', async () => {
    const f = fake()
    const pager = createPager(f.endpoint, base, cursor)
    const first = pager.load(); f.release(0); await first
    const second = pager.next()
    expect(pager.state).toMatchObject({ loading: true, target: 2, page: 1 })
    f.release(1); await second
    const back = pager.goTo(1)
    expect(pager.state).toMatchObject({ loading: false, target: null, page: 1 })
    expect(f.calls).toHaveLength(2)
    await back
  })
})

describe('a refresh and a move can be told apart while loading', () => {
  it('refresh: target is the shown page; a move: target is another page; settled: target is null', async () => {
    const f = fake()
    const pager = createPager(f.endpoint, base, numbered)
    const first = pager.load(); f.release(0); await first
    const refreshing = pager.refresh()
    expect(pager.state).toMatchObject({ loading: true, target: 1, page: 1 })
    f.release(1); await refreshing
    const moving = pager.goTo(3)
    expect(pager.state.loading).toBe(true)
    expect(pager.state.target).not.toBe(pager.state.page)
    f.release(2); await moving
    expect(pager.state.target).toBeNull()
  })
})

describe('stopping a pager', () => {
  it('an abort with a move in flight notifies once more, with loading false', async () => {
    const f = fake()
    const stop = new AbortController()
    const pager = createPager(f.endpoint, base, { ...numbered, signal: stop.signal })
    const first = pager.load(); f.release(0); await first
    const moving = pager.goTo(2)
    const seen: boolean[] = []
    pager.subscribe(() => seen.push(pager.state.loading))
    stop.abort()
    await moving
    expect(seen).toEqual([false])
    expect(pager.state).toMatchObject({ loading: false, target: null })
  })

  it('unsubscribing first, then aborting, reaches the listener no more', async () => {
    const f = fake()
    const stop = new AbortController()
    const pager = createPager(f.endpoint, base, { ...numbered, signal: stop.signal })
    const first = pager.load(); f.release(0); await first
    const moving = pager.goTo(2)
    let calls = 0
    const unsubscribe = pager.subscribe(() => { calls++ })
    unsubscribe()
    stop.abort()
    await moving
    expect(calls).toBe(0)
  })
})

describe("refresh() and the endpoint's cacheMiddleware", () => {
  type Item = { n: number }
  function setup(skip: boolean) {
    let n = 0
    const mock = mockFetch({ 'GET /api/items': () => jsonResponse({ n: ++n }) })
    const cache = cacheMiddleware()
    const api = createApi({
      baseUrl: '/api',
      fetch: mock.fetch,
      requests: { list: defineRequest<Item, { page: number }>()({ method: 'GET', path: '/items', middleware: [cache] }) },
    })
    const pager = createPager(api.list, { page: 1 }, { toParams: page => ({ page }), ...(skip ? { skipMiddleware: [cache] } : {}) })
    return { mock, api, pager }
  }

  it('without skipMiddleware, the cache answers refresh() and nothing is sent', async () => {
    const { mock, pager } = setup(false)
    await pager.load()
    await pager.refresh()
    expect(mock.callCount('GET /api/items')).toBe(1)
    expect(pager.state.data).toEqual({ n: 1 })
  })

  it('with skipMiddleware: [cache], refresh() reaches the server and refreshes the cache entry', async () => {
    const { mock, api, pager } = setup(true)
    await pager.load()
    await pager.refresh()
    expect(mock.callCount('GET /api/items')).toBe(2)
    expect(pager.state.data).toEqual({ n: 2 })
    // A plain call through the cache now gets the refreshed answer without sending.
    const direct = await api.list({ page: 1 })
    expect(direct.data).toEqual({ n: 2 })
    expect(mock.callCount('GET /api/items')).toBe(2)
  })
})

describe('the Results the pager builds itself', () => {
  const empty = (params: unknown) => ({ method: '', url: '', params, name: '' })

  it('a callback that threw: request has empty method, url and name, and the params', async () => {
    const f = fake()
    const pager = createPager(f.endpoint, base, { toParams: () => { throw new Error('bad') } })
    const result = await pager.load()
    expect(result?.error?.kind).toBe('middleware')
    expect(result?.error?.request).toEqual(empty(base))
  })

  it('a stopped pager: every move', async () => {
    const f = fake()
    const stop = new AbortController()
    stop.abort()
    const pager = createPager(f.endpoint, base, { ...numbered, signal: stop.signal })
    const result = await pager.load()
    expect(result?.error?.kind).toBe('abort')
    expect(result?.error?.request).toEqual(empty(base))
  })

  it('an overtaken move whose endpoint ignored its signal', async () => {
    const f = fake({ honour: false })
    const pager = createPager(f.endpoint, base, numbered)
    const first = pager.load()
    const second = pager.goTo(2)
    f.release(0)
    const overtaken = await first
    expect(overtaken?.error?.kind).toBe('abort')
    expect(overtaken?.error?.request).toEqual(empty(base))
    f.release(1); await second
  })

  it("an overtaken move a liaise endpoint answered keeps the endpoint's own request details", async () => {
    const f = fake()
    const pager = createPager(f.endpoint, base, numbered)
    const first = pager.load()
    const second = pager.goTo(2)
    const overtaken = await first
    expect(overtaken?.error?.kind).toBe('abort')
    expect(overtaken?.error?.request).toMatchObject({ method: 'GET', url: '/items', name: 'list' })
    f.release(1); await second
  })
})
