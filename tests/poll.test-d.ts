import { describe, it, expectTypeOf } from 'vitest'
import { createApi, createGraphQL, defineRequest, Operation, gql, poll, pollUntil } from '../src/index.js'
import type { Pollable, PollParams, Result, SuccessResult } from '../src/index.js'

type Job = { id: string; status: string }
const getJob = defineRequest<Job>()({ method: 'GET', path: '/jobs/:id' })
const api = createApi({ baseUrl: 'https://api.test', requests: { getJob } })

describe('poll types', () => {
  it('infers the callback Result and the until SuccessResult from the endpoint', () => {
    poll(api.getJob, { id: '1' }, r => { expectTypeOf(r).toEqualTypeOf<Result<Job>>() }, { every: 1000 })
    pollUntil(api.getJob, { id: '1' }, { every: 1000, until: r => { expectTypeOf(r).toEqualTypeOf<SuccessResult<Job>>(); return true } })
    expectTypeOf(pollUntil(api.getJob, { id: '1' }, { every: 1, until: () => true })).toEqualTypeOf<Promise<Result<Job>>>()
  })

  it('checks params against the endpoint', () => {
    // @ts-expect-error id is required
    poll(api.getJob, {}, () => {}, { every: 1000 })
    // @ts-expect-error id is required
    pollUntil(api.getJob, {}, { every: 1000, until: () => true })
  })

  it('accepts a GraphQL operation', () => {
    const getStats = new Operation<Record<string, never>, { stats: { n: number } }>({ operation: gql`query GetStats { stats { n } }` })
    const graph = createGraphQL({ endpoint: 'https://api.test/graphql', operations: { getStats } })
    expectTypeOf(graph.getStats).toMatchTypeOf<Pollable<Record<string, never>, { stats: { n: number } }>>()
  })
})

describe('poll params as a function (#31)', () => {
  type Feed = { latest: number }
  const changes = defineRequest<Feed, { since?: number }>()({ method: 'GET', path: '/changes' })
  const feed = createApi({ baseUrl: 'https://api.test', requests: { changes } })

  it("types `last` as the endpoint's success and checks what the function returns", () => {
    poll(feed.changes, last => {
      expectTypeOf(last).toEqualTypeOf<SuccessResult<Feed> | undefined>()
      return { since: last?.data.latest }
    }, r => { expectTypeOf(r).toEqualTypeOf<Result<Feed>>() }, { every: 1000 })
    pollUntil(feed.changes, last => ({ since: last?.data.latest }), { every: 1000, until: r => r.data.latest > 3 })
    // @ts-expect-error — `after` is not a param of the endpoint
    poll(feed.changes, () => ({ after: 1 }), () => {}, { every: 1000 })
    // @ts-expect-error — id is required
    pollUntil(api.getJob, () => ({}), { every: 1000, until: () => true })
  })

  it('still takes plain params whose fields share names with a function, except bind', () => {
    const dial = defineRequest<Feed, { call: string; apply?: boolean }>()({ method: 'GET', path: '/dial' })
    const phone = createApi({ baseUrl: 'https://api.test', requests: { dial } })
    poll(phone.dial, { call: 'x', apply: true }, () => {}, { every: 1000 })
    pollUntil(phone.dial, last => ({ call: last ? 'y' : 'x' }), { every: 1000, until: () => true })
  })

  it('refuses plain params with a bind field, and takes them from a function', () => {
    const tie = defineRequest<Feed, { bind: string }>()({ method: 'GET', path: '/tie' })
    const knot = createApi({ baseUrl: 'https://api.test', requests: { tie } })
    // @ts-expect-error — plain params can't have bind (MIGRATION.md, 5.5.0)
    poll(knot.tie, { bind: 'x' }, () => {}, { every: 1000 })
    poll(knot.tie, () => ({ bind: 'x' }), () => {}, { every: 1000 })
  })

  it('takes a PollParams value, as a wrapper forwards it', () => {
    const forward = <P extends object, R>(ep: Pollable<P, R>, params: PollParams<P, R>) => {
      poll(ep, params, () => {}, { every: 1000 })
      return pollUntil(ep, params, { every: 1000, until: () => true })
    }
    forward(feed.changes, last => ({ since: last?.data.latest }))
    forward(feed.changes, { since: 1 })
  })

  it('exports PollParams', () => {
    expectTypeOf<PollParams<{ since?: number }, Feed>>().toEqualTypeOf<{ since?: number } | ((last: SuccessResult<Feed> | undefined) => { since?: number })>()
  })
})
