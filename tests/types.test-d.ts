import { describe, it, expectTypeOf } from 'vitest'
import { createApi } from '../src/create-api.js'
import { Request } from '../src/request.js'
import type { MiddlewareContext, CallOptions, FetchOptions, RequestConfig, ApiConfig, GraphQLBaseConfig } from '../src/types.js'
import type { ApiErrorKind } from '../src/types.js'
import { successResult, errorResult, mockFetch } from '../src/testing.js'
import type { ApiError, Result } from '../src/types.js'
import type { StandardSchemaV1 } from '../src/types.js'
import type { PathParams } from '../src/define-request.js'
import { defineRequest } from '../src/define-request.js'
import { logMiddleware } from '../src/built-in-middleware.js'
import { paginate } from '../src/paginate.js'
import { createGraphQL, Operation, gql } from '../src/graphql.js'
import { withHeaders } from '../src/with-headers.js'
import type { WithHeadersOptions } from '../src/index.js'
import type { ErrorsOf } from '../src/types.js'
import { poll, pollUntil } from '../src/poll.js'
import type { Pollable } from '../src/poll.js'
import { createPager } from '../src/pager.js'

interface User { id: string; name: string }

const api = createApi({
  baseUrl: '/api',
  requests: {
    getUser: new Request<{ id: string }, User>({ method: 'GET', path: '/users/:id' }),
    health: new Request<Record<string, never>, { ok: boolean }>({ method: 'GET', path: '/health' }),
  },
})

describe('public type surface', () => {
  it('infers params and response from Request generics', async () => {
    const r = await api.getUser({ id: '1' })
    expectTypeOf(r.data).toEqualTypeOf<User | null>()
  })

  it('makes params optional for a no-param endpoint', () => {
    expectTypeOf(api.health).parameters.toMatchTypeOf<[({} | undefined)?, (CallOptions | undefined)?]>()
  })

  it('accepts timeout and skipMiddleware on CallOptions', () => {
    // Both were added to CallOptions by 2.2.0 but neither had a type-level
    // assertion, so either could be dropped without a single test noticing.
    const options: CallOptions = { timeout: 5_000, skipMiddleware: [] }
    expectTypeOf(options.timeout).toEqualTypeOf<number | undefined>()
    expectTypeOf(api.getUser).toBeCallableWith({ id: '1' }, { timeout: 5_000 })
  })

  it('lets a consumer construct a MiddlewareContext without every optional field', () => {
    // This is the 2.1.0 regression: `signal` was briefly REQUIRED, so this
    // literal stopped compiling for anyone unit-testing their own middleware.
    const ctx: MiddlewareContext = {
      request: {
        method: 'GET',
        url: '/test',
        path: '/test',
        params: {},
        headers: new Headers(),
        body: null,
      },
      requestName: 'test',
    }
    expectTypeOf(ctx.requestName).toEqualTypeOf<string>()
  })
})

describe('ApiErrorKind', () => {
  it('covers every category the library can produce', () => {
    expectTypeOf<ApiErrorKind>().toEqualTypeOf<
      'http' | 'network' | 'abort' | 'timeout' | 'parse' | 'middleware'
    >()
  })
})

describe('Result narrows like a discriminated union', () => {
  it('narrows data after an early return on error', async () => {
    const { data, error } = await api.getUser({ id: '1' })
    if (error) return
    expectTypeOf(data).toEqualTypeOf<User>()
  })

  it('narrows in both directions on an explicit null check', async () => {
    const r = await api.getUser({ id: '1' })
    if (r.error === null) expectTypeOf(r.data).toEqualTypeOf<User>()
    else expectTypeOf(r.data).toEqualTypeOf<null>()
  })

  it('gives a non-null Response on the success branch', async () => {
    const r = await api.getUser({ id: '1' })
    if (r.error) return
    expectTypeOf(r.response).toEqualTypeOf<Response>()
  })
})

describe('Request generics are not structurally interchangeable', () => {
  it('rejects a Request with different generics', () => {
    interface Post { slug: string }
    const getPost = new Request<{ slug: string }, Post>({ method: 'GET', path: '/posts/:slug' })
    // @ts-expect-error — a Post request is not a User request
    const wrong: Request<{ id: string }, User> = getPost
    void wrong
  })

  it('still infers params and response through createApi', async () => {
    const r = await api.getUser({ id: '1' })
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<User>()
  })
})

// These assert the builders' PUBLIC contract — that `Result<T>` narrowing
// still works for consumers. The internal migration to `SuccessResult<T>` /
// `ErrorResult<T>` locals is enforced by `npm run typecheck`, not by these.
describe('testing builders produce valid union members', () => {
  it('successResult is a SuccessResult', () => {
    const r = successResult({ id: '1' })
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<{ id: string }>()
    expectTypeOf(r.response).toEqualTypeOf<Response>()
  })

  it('errorResult is an ErrorResult', () => {
    const r = errorResult<{ id: string }>(500)
    // errorResult()'s declared return type stays `Result<T>` (a union), so —
    // symmetric with the guard clause above — narrow before asserting.
    if (!r.error) return
    expectTypeOf(r.data).toEqualTypeOf<null>()
    expectTypeOf(r.error).toEqualTypeOf<ApiError>()
  })

  it('errorResult({ kind }) returns the same Result<T> as the positional form', () => {
    expectTypeOf(errorResult<{ id: string }>({ kind: 'timeout' })).toEqualTypeOf<Result<{ id: string }>>()
    expectTypeOf(errorResult<{ id: string }>(404)).toEqualTypeOf<Result<{ id: string }>>()
  })

  it('errorResult({ kind }) accepts each kind with the fields it can have', () => {
    errorResult({ kind: 'http', status: 409, statusText: 'Conflict', body: {}, headers: { a: 'b' }, request: { name: 'x' } })
    errorResult({ kind: 'http', status: 200, statusText: 'GraphQL Error', body: [], partialData: { me: null } })
    errorResult({ kind: 'parse', status: 200, body: [] })
    errorResult({ kind: 'network' })
    errorResult({ kind: 'timeout', request: { operationType: 'mutation' } })
    errorResult({ kind: 'abort', body: new Error('x') })
    errorResult({ kind: 'middleware' })
  })

  it('errorResult({ kind }) refuses a field the kind cannot have', () => {
    // @ts-expect-error — a no-response kind has no status (it is always 0)
    errorResult({ kind: 'timeout', status: 504 })
    // @ts-expect-error — a no-response kind has no headers
    errorResult({ kind: 'network', headers: { a: 'b' } })
    // @ts-expect-error — partialData is a GraphQL error's, which is kind 'http'
    errorResult({ kind: 'parse', partialData: {} })
    // @ts-expect-error — not an error kind
    errorResult({ kind: 'offline' })
  })
})

describe("responseType: 'none'", () => {
  it('gives data type undefined on the success branch', async () => {
    const noneApi = createApi({
      baseUrl: '/api',
      requests: {
        del: new Request<{ id: string }, undefined>({
          method: 'DELETE', path: '/u/:id', responseType: 'none',
        }),
      },
    })
    const r = await noneApi.del({ id: '1' })
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<undefined>()
  })

  it('still narrows normally for an ordinary request', async () => {
    const r = await api.getUser({ id: '1' })
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<User>()
  })

  it("does NOT refuse responseType 'none' paired with a declared response body — convention, not a compiler guarantee", () => {
    // A type-level guard here was tried (an overload pair) and dropped: see
    // the JSDoc on `ResponseType` in src/types.ts. TS's overload resolution
    // falls through to the general `RequestConfig` overload for any call a
    // narrower one rejects, so the guard never actually fired. This
    // compiles today; it is a documented convention violation, not a caught
    // one. Do NOT re-add a `// @ts-expect-error` above this — there is
    // nothing here for the compiler to flag.
    //
    // As of 4.1.0 `defineRequest` DOES catch this — see "defineRequest — the
    // responseType: none guard" below. This test is the `new Request` half of
    // that comparison: the class still cannot, for the reason above, and that
    // is why the factory exists. Still do NOT add a `@ts-expect-error` here.
    new Request<{ id: string }, User>({ method: 'DELETE', path: '/u/:id', responseType: 'none' })
  })

  // Regression coverage for the guard's original break: a `RequestConfig`-
  // typed variable, and a spread of one, must both still construct a
  // `Request` whose `TResponse` is a concrete (non-undefined) type. Both of
  // these failed to compile under the single conditional constructor
  // signature that actually shipped and broke this; the overload pair
  // attempted later silently rejected nothing instead.
  it('accepts a RequestConfig-typed variable even when TResponse is concrete', () => {
    const cfg: RequestConfig = { method: 'GET', path: '/u/:id' }
    const req = new Request<{ id: string }, User>(cfg)
    expectTypeOf(req).toEqualTypeOf<Request<{ id: string }, User>>()
  })

  it('accepts a spread of a RequestConfig-typed variable even when TResponse is concrete', () => {
    const base: RequestConfig = { method: 'GET', path: '/u/:id' }
    const req = new Request<{ id: string }, User>({ ...base, path: '/x' })
    expectTypeOf(req).toEqualTypeOf<Request<{ id: string }, User>>()
  })
})

describe('defineRequest — the path parser', () => {
  it('extracts exactly the tokens buildUrl substitutes', () => {
    // Deliberately duplicates tests/define-request.test.ts's case table. That
    // test proves what the RUNTIME does; this one proves what the TYPE says.
    // A single case table would prove only that a file agrees with itself.
    expectTypeOf<keyof PathParams<'/users/:id'>>().toEqualTypeOf<'id'>()
    expectTypeOf<keyof PathParams<'/orgs/:org/repos/:repo'>>().toEqualTypeOf<'org' | 'repo'>()
    expectTypeOf<keyof PathParams<'/health'>>().toEqualTypeOf<never>()
    expectTypeOf<keyof PathParams<'/orgs/:id/members/:id'>>().toEqualTypeOf<'id'>()
    expectTypeOf<keyof PathParams<'/users/:id.json'>>().toEqualTypeOf<'id'>()
    expectTypeOf<keyof PathParams<'/a/:id-b'>>().toEqualTypeOf<'id'>()
    expectTypeOf<keyof PathParams<'/users/:id_v2'>>().toEqualTypeOf<'id_v2'>()
    expectTypeOf<keyof PathParams<'/a/:one/b/:two/c/:three'>>().toEqualTypeOf<'one' | 'two' | 'three'>()
    // A '?' ends a token name too — the spec flagged this as assumed rather
    // than tested. Note buildUrl produces a second '?' if the call also has
    // query params (BACKLOG §2.3); that is pre-existing and not this feature's.
    expectTypeOf<keyof PathParams<'/search/:q?x=1'>>().toEqualTypeOf<'q'>()
    // A token must BEGIN a path segment, matching buildUrl's Phase 1 and 1b. A
    // colon inside a segment — a Google-style custom method, or a time — is not
    // a token.
    expectTypeOf<keyof PathParams<'/v1/documents:batchGet'>>().toEqualTypeOf<never>()
    expectTypeOf<keyof PathParams<'/events/at/12:30'>>().toEqualTypeOf<never>()
    expectTypeOf<keyof PathParams<'/v1/docs:run/:id'>>().toEqualTypeOf<'id'>()
    expectTypeOf<keyof PathParams<'/v1/operations/:name:cancel'>>().toEqualTypeOf<'name'>()
    expectTypeOf<keyof PathParams<'/login?next=/:id'>>().toEqualTypeOf<'id'>()
    // ...but a token at character zero IS one: buildUrl's anchor is the start of
    // each split('/') segment, and segment 0 begins at index 0 whether or not the
    // path has a leading slash.
    expectTypeOf<keyof PathParams<':id'>>().toEqualTypeOf<'id'>()
    expectTypeOf<keyof PathParams<':id/foo'>>().toEqualTypeOf<'id'>()
    expectTypeOf<keyof PathParams<'users/:id'>>().toEqualTypeOf<'id'>()
  })
})

describe('defineRequest — inference through createApi', () => {
  interface Repo { id: string }

  const inferApi = createApi({
    baseUrl: '/api',
    requests: {
      getUser: defineRequest<User>()({ method: 'GET', path: '/users/:id' }),
      listRepos: defineRequest<Repo[], { page?: number }>()({ method: 'GET', path: '/orgs/:org/repos' }),
      health: defineRequest<{ ok: boolean }>()({ method: 'GET', path: '/health' }),
      legacy: new Request<{ id: string }, User>({ method: 'GET', path: '/legacy/:id' }),
    },
  })

  it('infers path params and keeps the response type', async () => {
    const r = await inferApi.getUser({ id: '42' })
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<User>()
  })

  it('accepts a numeric path param', () => {
    expectTypeOf(inferApi.getUser).toBeCallableWith({ id: 42 })
  })

  it('merges extra params and keeps them optional', () => {
    expectTypeOf(inferApi.listRepos).toBeCallableWith({ org: 'acme' })
    expectTypeOf(inferApi.listRepos).toBeCallableWith({ org: 'acme', page: 2 })
  })

  it('leaves params optional for a path with no tokens', () => {
    expectTypeOf(inferApi.health).toBeCallableWith()
  })

  it('coexists with new Request in one client', async () => {
    const r = await inferApi.legacy({ id: '1' })
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<User>()
  })

  it('rejects the wrong param name, an object value, a missing path param, and a typo', () => {
    // @ts-expect-error  the path says :id, not :userId — the whole point
    void inferApi.getUser({ userId: '42' })
    // @ts-expect-error  a path param cannot be an object
    void inferApi.getUser({ id: { a: 1 } })
    // @ts-expect-error  org comes from the path and is required
    void inferApi.listRepos({ page: 2 })
    // @ts-expect-error  typo in an extra param
    void inferApi.listRepos({ org: 'acme', pge: 2 })
  })
})

describe('defineRequest — the responseType: none guard', () => {
  it("accepts 'none' when TResponse is undefined", async () => {
    // `toMatchTypeOf<Request<object, undefined>>()` is structural and this
    // shape is nearly vacuous — it would pass for almost any Request. Route
    // it through createApi instead and pin the thing that actually matters:
    // `data` is `undefined` on the success branch, in the style of the
    // `responseType: 'none'` describe block above.
    const pingApi = createApi({
      baseUrl: '/api',
      requests: {
        ping: defineRequest<undefined>()({ method: 'POST', path: '/ping', responseType: 'none' }),
      },
    })
    const r = await pingApi.ping()
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<undefined>()
  })

  it("rejects 'none' paired with a declared response body", () => {
    // This is what 3.1.0 tried and dropped. An overload pair could not do it:
    // TS falls through to the general signature for any call the narrow one
    // refuses, so the guard reported nothing. A single signature has nothing
    // to fall through to.
    // @ts-expect-error  declaring User while saying the body is empty
    defineRequest<User>()({ method: 'DELETE', path: '/u/:id', responseType: 'none' })
  })

  it('still accepts a RequestConfig-typed variable and a spread of one, and keeps TResponse', async () => {
    // The naive guard — constraining the config whenever TResponse is not
    // undefined — rejects BOTH of these, and both must keep compiling. They
    // are the forms src/types.ts's ResponseType JSDoc names as the reason the
    // original guard had to stay permissive.
    //
    // Compiling is not enough. The schema-conflict guard's first cut asked
    // "was a schema given?" one way for the guard and a different way for the
    // return type, so both of these compiled while silently discarding the
    // explicit TResponse — `data` came back `unknown`, not `User`, with no
    // error anywhere. Route through createApi and assert on `data` so a
    // regression like that fails loudly instead of merely failing to compile.
    const loose: RequestConfig = { method: 'GET', path: '/x' }
    const wideApi = createApi({
      baseUrl: '/api',
      requests: {
        bare: defineRequest<User>()(loose),
        spread: defineRequest<User>()({ ...loose, path: '/users/:id' }),
      },
    })

    const bareResult = await wideApi.bare()
    if (bareResult.error) return
    expectTypeOf(bareResult.data).toEqualTypeOf<User>()

    const spreadResult = await wideApi.spread({ id: '1' })
    if (spreadResult.error) return
    expectTypeOf(spreadResult.data).toEqualTypeOf<User>()
  })

  it("accepts an ordinary responseType alongside a real response type", () => {
    defineRequest<User>()({ method: 'GET', path: '/u/:id', responseType: 'json' })
  })
})

describe('defineRequest — the fragment guard', () => {
  it('rejects a fragment in the path literal', () => {
    // BACKLOG §2.5. 4.2.1 made the RUNTIME refuse a fragment, because fetch
    // never transmits one -- so this endpoint compiled happily and then failed
    // on every single call. A type that accepts what the runtime refuses is
    // the same divergence §2.4 closed in the other direction, and this library
    // exists to not have it.
    // @ts-expect-error  a fragment is never sent, so it cannot be in a path
    defineRequest<User>()({ method: 'GET', path: '/docs#section' })
  })

  it('rejects a fragment anywhere in the path, not just at the end', () => {
    // @ts-expect-error  the guard keys on the '#', wherever it sits
    defineRequest<User>()({ method: 'GET', path: '/a#b/c' })
  })

  it('accepts a path containing no fragment', () => {
    // The positive half. A guard that rejects everything passes its own
    // negative test while making the feature unusable.
    defineRequest<User>()({ method: 'GET', path: '/docs/section' })
  })

  it('keeps inferring path params on a fragment-free path', () => {
    // The guard intersects into the same config parameter that carries the
    // inference, so a mistake there would take TPath down with it.
    const getDoc = defineRequest<User>()({ method: 'GET', path: '/docs/:id' })
    const docApi = createApi({ baseUrl: '/api', requests: { getDoc } })
    docApi.getDoc({ id: '1' })
    // @ts-expect-error  :id is still required, and still named id
    docApi.getDoc({ docId: '1' })
  })

  it('stays quiet for a path that is not a literal', () => {
    // The permissiveness constraint that sank the 3.1.0 guard, applied here:
    // `string extends \`${string}#${string}\`` is false, so a widened path is
    // never rejected. A config loaded at runtime cannot be checked at compile
    // time, and refusing it would make the factory unusable for that shape.
    const path: string = '/docs#section'
    defineRequest<User>()({ method: 'GET', path })

    const loose: RequestConfig = { method: 'GET', path: '/docs#section' }
    defineRequest<User>()({ ...loose, path: loose.path })
  })
})

describe('defineRequest — the query-string token guard', () => {
  // 5.2.1. A path template can't fill a query string: the runtime refuses
  // '?:name', '&:name' and '=:name' after the '?', so the type refuses them too,
  // the same way FragmentGuard keeps the type from accepting what the runtime
  // refuses.
  it('rejects ?:name in the path literal', () => {
    // @ts-expect-error  a path template cannot fill a query string
    defineRequest<User>()({ method: 'GET', path: '/v2/simple/price?:qs' })
  })

  it('rejects &:name and =:name', () => {
    // @ts-expect-error  a :name after & is in the query string
    defineRequest<User>()({ method: 'GET', path: '/search?x=1&:sort' })
    // @ts-expect-error  a :name after = is in the query string
    defineRequest<User>()({ method: 'GET', path: '/search?sort=:sort' })
  })

  it('accepts a fixed query string, a token before the ?, and a colon inside a query value', () => {
    // The positive half: only a :name right after ?, & or = is refused.
    defineRequest<User>()({ method: 'GET', path: '/search?x=1' })
    defineRequest<User>()({ method: 'GET', path: '/events?at=12:30' })
    defineRequest<User>()({ method: 'GET', path: '/search?x=:' })
    // A :name right after a '/' is a path token wherever it is, as at runtime.
    defineRequest<User>()({ method: 'GET', path: '/login?next=/:id' })
    const search = defineRequest<User>()({ method: 'GET', path: '/search/:q?x=1' })
    const searchApi = createApi({ baseUrl: '/api', requests: { search } })
    searchApi.search({ q: 'hi' })
    // @ts-expect-error  :q is still required, and still named q
    searchApi.search({ query: 'hi' })
  })

  it('declares query params in the second type argument instead', () => {
    const price = defineRequest<User, { ids: string; vs_currencies: string }>()({ method: 'GET', path: '/v2/simple/price' })
    const priceApi = createApi({ baseUrl: '/api', requests: { price } })
    priceApi.price({ ids: 'bitcoin', vs_currencies: 'usd' })
  })

  it('stays quiet for a path that is not a literal', () => {
    const path: string = '/v2/simple/price?:qs'
    defineRequest<User>()({ method: 'GET', path })
  })
})

describe('defineRequest — schema-inferred response types', () => {
  const evenSchema: StandardSchemaV1<number> = {
    '~standard': { version: 1, vendor: 'test', validate: (v: unknown) => ({ value: v as number }) },
  }
  const userSchema: StandardSchemaV1<User> = {
    '~standard': { version: 1, vendor: 'test', validate: (v: unknown) => ({ value: v as User }) },
  }
  // A schema whose OUTPUT is `unknown` — the same shape a bare `RequestConfig`
  // variable's own `schema` field infers as. Distinct from `evenSchema` and
  // `userSchema` above, which both carry a concrete Output and so DO conflict
  // with an explicit response type.
  const looseSchema: StandardSchemaV1<unknown> = {
    '~standard': { version: 1, vendor: 'test', validate: (v: unknown) => ({ value: v }) },
  }

  const schemaApi = createApi({
    baseUrl: '/api',
    requests: {
      fromSchema:       defineRequest()({ method: 'GET', path: '/users/:id', schema: userSchema }),
      explicit:         defineRequest<User>()({ method: 'GET', path: '/users/:id' }),
      neither:          defineRequest()({ method: 'GET', path: '/x' }),
      explicitAndLoose: defineRequest<User>()({ method: 'GET', path: '/users/:id', schema: looseSchema }),
    },
  })

  it('takes the response type from the schema', async () => {
    const r = await schemaApi.fromSchema({ id: '1' })
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<User>()
  })

  it('still infers path params alongside a schema', () => {
    expectTypeOf(schemaApi.fromSchema).toBeCallableWith({ id: '42' })
    // @ts-expect-error  the path says :id
    void schemaApi.fromSchema({ userId: '42' })
  })

  it('honours an explicit response type when there is no schema', async () => {
    const r = await schemaApi.explicit({ id: '1' })
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<User>()
  })

  it('honours an explicit response type when the schema carries no type information', async () => {
    // A schema whose OUTPUT is `unknown` (or `any`) is treated as no schema at
    // all — see SchemaConflictGuard's JSDoc. It neither conflicts with the
    // explicit type (contrast the next test, where the schemas DO carry a
    // concrete Output) nor gets read for the response type: the explicit
    // TResponse wins. This is what lets a widened `RequestConfig`-typed
    // config's inherited `schema?: StandardSchemaV1<unknown>` field coexist
    // with an explicit response type at all.
    const r = await schemaApi.explicitAndLoose({ id: '1' })
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<User>()
  })

  it('is unknown when neither is given, exactly as 4.1.1 behaved', async () => {
    const r = await schemaApi.neither()
    if (r.error) return
    expectTypeOf(r.data).toEqualTypeOf<unknown>()
  })

  it('refuses a schema alongside an explicit response type, even when they agree', () => {
    // Two sources of truth that can drift apart. The failure this prevents is
    // temporal: the schema changes, the explicit type is now wrong, and nothing
    // says so because it was never being read.
    // @ts-expect-error  they disagree
    defineRequest<User>()({ method: 'GET', path: '/u', schema: evenSchema })
    // @ts-expect-error  ...and they agree
    defineRequest<User>()({ method: 'GET', path: '/u', schema: userSchema })
  })

  it('leaves the empty-body guard and widened configs alone', async () => {
    defineRequest<undefined>()({ method: 'POST', path: '/p', responseType: 'none' })

    // Compiling alone doesn't prove TResponse survived — see the identical
    // regression note on "still accepts a RequestConfig-typed variable and a
    // spread of one" in the responseType: 'none' guard block above. Assert on
    // `data` here too.
    const loose: RequestConfig = { method: 'GET', path: '/x' }
    const wideApi = createApi({
      baseUrl: '/api',
      requests: {
        bare: defineRequest<User>()(loose),
        spread: defineRequest<User>()({ ...loose, path: '/users/:id' }),
      },
    })

    const bareResult = await wideApi.bare()
    if (bareResult.error) return
    expectTypeOf(bareResult.data).toEqualTypeOf<User>()

    const spreadResult = await wideApi.spread({ id: '1' })
    if (spreadResult.error) return
    expectTypeOf(spreadResult.data).toEqualTypeOf<User>()

    // @ts-expect-error  the empty-body guard still fires
    defineRequest<User>()({ method: 'DELETE', path: '/u', responseType: 'none' })
  })
})

describe('client-level timeout (5.1.0)', () => {
  it('is an optional number on createApi, and a number or { queries, mutations } on createGraphQL (5.5.0)', () => {
    expectTypeOf<ApiConfig<{}>['timeout']>().toEqualTypeOf<number | undefined>()
    expectTypeOf<GraphQLBaseConfig['timeout']>().toEqualTypeOf<number | { queries?: number; mutations?: number } | undefined>()
  })
})

describe('log option (5.1.0)', () => {
  it('accepts true or options, rejects anything else; logMiddleware takes options', () => {
    createApi({ baseUrl: '/api', requests: {}, log: true })
    createApi({ baseUrl: '/api', requests: {}, log: { enabled: true, data: true } })
    // @ts-expect-error  log is a boolean or LogOptions
    createApi({ baseUrl: '/api', requests: {}, log: 'yes' })
    logMiddleware({ data: true })
    logMiddleware({ enabled: false })
  })

  it('logMiddleware still goes in a middleware list bare, and called', () => {
    createApi({ baseUrl: '/api', requests: {}, middleware: [logMiddleware] })
    createApi({ baseUrl: '/api', requests: {}, middleware: [logMiddleware({ data: true })] })
  })
})

describe('getHeaders (5.1.0)', () => {
  it('is on every method and returns a plain string record', () => {
    expectTypeOf(api.getUser.getHeaders()).toEqualTypeOf<Record<string, string>>()
    expectTypeOf(api.health.getHeaders).toEqualTypeOf<() => Record<string, string>>()
  })

  it('does not break paginate, nor calling the method', () => {
    paginate(api.getUser, { id: '1' }, { next: () => undefined })
    expectTypeOf(api.getUser({ id: '1' })).resolves.toHaveProperty('data')
  })

  it('is on every GraphQL method too, flat and split', () => {
    const getX = new Operation<Record<string, never>, { x: number }>({ operation: gql`query { x }` })
    const flat = createGraphQL({ endpoint: '/graphql', operations: { getX } })
    expectTypeOf(flat.getX.getHeaders()).toEqualTypeOf<Record<string, string>>()
    const split = createGraphQL({ endpoint: '/graphql', queries: { getX }, mutations: { setX: getX } })
    expectTypeOf(split.query.getX.getHeaders()).toEqualTypeOf<Record<string, string>>()
    expectTypeOf(split.mutation.setX.getHeaders()).toEqualTypeOf<Record<string, string>>()
  })
})

describe('the fetch option', () => {
  it('accepts the global fetch, mockFetch().fetch and a narrow function', () => {
    createApi({ baseUrl: '/api', requests: {}, fetch })
    createApi({ baseUrl: '/api', requests: {}, fetch: mockFetch({}).fetch })
    createApi({ baseUrl: '/api', requests: {}, fetch: (url: string, init: RequestInit) => globalThis.fetch(url, init) })
    createGraphQL({ endpoint: '/graphql', operations: {}, fetch })
  })
  it('refuses something that is not a fetch', () => {
    // @ts-expect-error a string is not a fetch
    createApi({ baseUrl: '/api', requests: {}, fetch: 'fetch' })
  })
})

describe('fetchOptions types', () => {
  it('accepts fetch options at every level', () => {
    const r = new Request<{ id: string }, User>({ method: 'GET', path: '/users/:id', fetchOptions: { cache: 'no-store' } })
    const client = createApi({ baseUrl: '/api', requests: { r }, fetchOptions: { credentials: 'include' } })
    client.r({ id: '1' }, { fetchOptions: { keepalive: true, priority: 'high' } })
    expectTypeOf<CallOptions['fetchOptions']>().toEqualTypeOf<FetchOptions | undefined>()
    expectTypeOf<MiddlewareContext['request']['fetchOptions']>().toEqualTypeOf<FetchOptions | undefined>()
  })
  it('accepts fetch options on createGraphQL and an Operation', () => {
    const op = new Operation<Record<string, never>, { ok: boolean }>({ operation: 'query { ok }', fetchOptions: { cache: 'no-store' } })
    createGraphQL({ endpoint: '/graphql', operations: { op }, fetchOptions: { credentials: 'include' } })
  })
  it('refuses the fields liaise controls', () => {
    // @ts-expect-error method is liaise's
    const a: FetchOptions = { method: 'DELETE' }
    // @ts-expect-error headers are liaise's
    const b: FetchOptions = { headers: {} }
    // @ts-expect-error body is liaise's
    const c: FetchOptions = { body: 'x' }
    // @ts-expect-error signal is liaise's
    const d: FetchOptions = { signal: AbortSignal.abort() }
    void [a, b, c, d]
  })
})

describe('withHeaders types', () => {
  it('a copy has the type of the client it copies', () => {
    expectTypeOf(withHeaders(api, { cookie: 'x' })).toEqualTypeOf<typeof api>()
  })

  it('accepts only a client', () => {
    // @ts-expect-error an object holding something other than endpoints is not a client
    withHeaders({ name: 'x' }, {})
    // @ts-expect-error a single endpoint is not a client
    withHeaders(api.getUser, {})
    // @ts-expect-error a number is not a client
    withHeaders(42, {})
  })

  it("doesn't change a client's keys: keyof typeof api is still just the endpoints", () => {
    expectTypeOf<keyof typeof api>().toEqualTypeOf<'getUser' | 'health'>()
    type Results = { [K in keyof typeof api]: Awaited<ReturnType<(typeof api)[K]>> }
    expectTypeOf<Results['health']['data']>().toEqualTypeOf<{ ok: boolean } | null>()
  })

  it('accepts GraphQL clients and either side of a split one', () => {
    const op = new Operation<Record<string, never>, { x: number }>({ operation: gql`query { x }` })
    const flat = createGraphQL({ endpoint: '/graphql', operations: { x: op } })
    const split = createGraphQL({ endpoint: '/graphql', queries: { x: op }, mutations: { y: op } })
    expectTypeOf(withHeaders(flat, {})).toEqualTypeOf<typeof flat>()
    expectTypeOf(withHeaders(split, {})).toEqualTypeOf<typeof split>()
    expectTypeOf(withHeaders(split.query, {})).toEqualTypeOf<typeof split.query>()
    // @ts-expect-error one operation is not a client
    withHeaders(flat.x, {})
  })

  it('exports WithHeadersOptions', () => {
    expectTypeOf<WithHeadersOptions>().toEqualTypeOf<{ dedupe?: boolean }>()
  })
})

describe('createGraphQL timeout per operation type', () => {
  it('takes a number or { queries, mutations }, and refuses other keys', () => {
    const getX = new Operation<Record<string, never>, { x: number }>({ operation: gql`query { x }` })
    createGraphQL({ endpoint: '/graphql', timeout: 1000, queries: { getX } })
    createGraphQL({ endpoint: '/graphql', timeout: { queries: 45_000 }, queries: { getX } })
    createGraphQL({ endpoint: '/graphql', timeout: { queries: 45_000, mutations: 0 }, operations: { getX } })
    // @ts-expect-error — the keys are `queries` and `mutations`
    createGraphQL({ endpoint: '/graphql', timeout: { query: 45_000 }, queries: { getX } })
    expectTypeOf<GraphQLBaseConfig['timeout']>().toEqualTypeOf<number | { queries?: number; mutations?: number } | undefined>()
  })
})

describe('dedupe with a key function (#29)', () => {
  it("types defineRequest's key argument as the endpoint's params", () => {
    const cards = defineRequest<User[], { cursor?: string }>()({
      method: 'GET',
      path: '/columns/:column_key/cards',
      dedupe: params => {
        expectTypeOf(params).toEqualTypeOf<{ column_key: string | number; cursor?: string }>()
        return params.column_key
      },
    })
    const client = createApi({ baseUrl: '', requests: { cards } })
    expectTypeOf(client.cards).parameter(0).toEqualTypeOf<{ column_key: string | number; cursor?: string }>()
    defineRequest()({
      method: 'GET',
      path: '/x/:id',
      // @ts-expect-error — `slug` is not a param of '/x/:id'
      dedupe: params => params.slug,
    })
  })

  it("types new Request's and new Operation's key argument from their generics", () => {
    new Request<{ board: string }, User>({ method: 'GET', path: '/b', dedupe: p => p.board })
    // @ts-expect-error — a key is a string or a number
    new Request<{ board: string }, User>({ method: 'GET', path: '/b', dedupe: p => ({ b: p.board }) })
    new Operation<{ column: string }, unknown>({ operation: gql`query Q { q }`, dedupe: v => v.column })
    // @ts-expect-error — `col` is not a variable
    new Operation<{ column: string }, unknown>({ operation: gql`query Q { q }`, dedupe: v => v.col })
  })

  it('keeps a bare RequestConfig assignable to defineRequest and to new Request', () => {
    const base: RequestConfig = { method: 'GET', path: '/x', dedupe: true }
    const keyed: RequestConfig = { method: 'GET', path: '/x', dedupe: (p: { id: string }) => p.id }
    new Request<{ id: string }, User>(keyed)
    const viaDefine = defineRequest<User>()({ ...base })
    createApi({ baseUrl: '', requests: { viaDefine } })
    expectTypeOf<RequestConfig['dedupe']>().toEqualTypeOf<boolean | ((params: any) => string | number) | undefined>()
  })
})

describe('declared error names', () => {
  interface Saved { id: string; text: string }
  const save = defineRequest<Saved, { id: string }>()({
    method: 'PUT',
    path: '/n/:id',
    errors: { conflict: 409, notFound: 404 },
  })
  const plain = defineRequest<Saved, { id: string }>()({ method: 'PUT', path: '/n/:id' })
  const untyped = new Request<{ id: string }, Saved>({ method: 'PUT', path: '/n/:id' })

  it('carries the declared names on the definition', () => {
    expectTypeOf<ErrorsOf<typeof save>>().toEqualTypeOf<'conflict' | 'notFound'>()
  })

  it('is never for a definition without errors, and string for new Request', () => {
    expectTypeOf<ErrorsOf<typeof plain>>().toEqualTypeOf<never>()
    expectTypeOf<ErrorsOf<typeof untyped>>().toEqualTypeOf<string>()
  })

  it('reads a widened RequestConfig as any name', () => {
    const widened: RequestConfig = { method: 'GET', path: '/x', errors: { conflict: 409 } }
    const viaDefine = defineRequest<Saved>()({ ...widened })
    expectTypeOf<ErrorsOf<typeof viaDefine>>().toEqualTypeOf<string>()
  })

  it('leaves the createApi call types as they were', () => {
    const client = createApi({ baseUrl: '', requests: { save, plain } })
    expectTypeOf(client.save).parameter(0).toEqualTypeOf<{ id: string }>()
    expectTypeOf(client.save).parameter(0).toEqualTypeOf<Parameters<typeof client.plain>[0]>()
    expectTypeOf(client.save).returns.toEqualTypeOf<ReturnType<typeof client.plain>>()
    expectTypeOf(client.save).returns.toEqualTypeOf<Promise<Result<Saved>>>()
  })

  it('is assignable to a Request that names no errors', () => {
    const asPlain: Request<{ id: string }, Saved> = save
    const alsoPlain: Request<{ id: string }, Saved> = plain
    expectTypeOf(asPlain).not.toBeAny()
    expectTypeOf(alsoPlain).not.toBeAny()
    expectTypeOf(save).toMatchTypeOf<Request<{ id: string }, Saved>>()
  })

  it('still feeds poll, pollUntil and createPager', () => {
    const client = createApi({ baseUrl: '', requests: { save } })
    const endpoint: Pollable<{ id: string }, Saved> = client.save
    expectTypeOf(endpoint).not.toBeAny()
    poll(client.save, { id: '1' }, () => {}, { every: 1_000 })()
    void pollUntil(client.save, { id: '1' }, { every: 1_000, until: () => true })
    createPager(client.save, { id: '1' }, { next: () => null })
  })

  it('still feeds paginate and withHeaders', () => {
    const client = createApi({ baseUrl: '', requests: { save } })
    paginate(client.save, { id: '1' }, { next: () => undefined })
    expectTypeOf(withHeaders(client, { cookie: 'x' })).toEqualTypeOf<typeof client>()
  })
})
