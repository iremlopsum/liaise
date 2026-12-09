// Compiled by scripts/types-compat.mjs against the PACKED liaise (what npm ships) on every
// TypeScript version listed there, with skipLibCheck off, so liaise's own .d.ts files are
// checked too. It touches every public entry point and the type shapes consumers rely on.
// The @ts-expect-error lines are guards: an unused one is an error, so they prove the
// checker really sees liaise's types on that version. Not part of the test suite or the
// build; 'liaise' resolves only inside the temp project the script creates.
import {
  createApi, Request, defineRequest, paginate, poll, pollUntil, ApiError,
  createGraphQL, Operation, gql, withHeaders,
} from 'liaise'
import type {
  Result, CallOptions, Middleware, MiddlewareContext, ApiConfig, RequestConfig,
  FetchOptions, WithHeadersOptions, PollOptions, PollParams, Pollable, PaginateOptions, StandardSchemaV1, ParamsOf,
} from 'liaise'
import { retryMiddleware, logMiddleware, cacheMiddleware, queueMiddleware } from 'liaise/middleware'
import type { QueueOptions } from 'liaise/middleware'
import { mockFetch, jsonResponse, successResult, errorResult, fetchFrom } from 'liaise/testing'
import { implement, mount } from 'liaise/server'
import type { HandlerContext, HandlerResult, MountOptions, Route } from 'liaise/server'

type User = { id: string; name: string }
const queueBy: QueueOptions = { key: ctx => ctx.requestName }
// @ts-expect-error — a key is a string
queueMiddleware({ key: () => 1 })
type Page = { items: User[]; next: string | null }

const auth: Middleware = async (ctx: MiddlewareContext, next) => {
  ctx.request.headers.set('authorization', 'Bearer x')
  return next()
}

const api = createApi({
  baseUrl: 'https://api.example.com',
  headers: { 'X-Client': 'web' },
  timeout: 5_000,
  fetchOptions: { credentials: 'include' },
  middleware: [auth, queueMiddleware(queueBy), retryMiddleware(2), logMiddleware(), cacheMiddleware({ ttl: 1_000 })],
  requests: {
    getUser: defineRequest<User>()({ method: 'GET', path: '/users/:id' }),
    search: defineRequest<User[], { q: string }>()({ method: 'GET', path: '/users', dedupe: true }),
    list: defineRequest<Page, { cursor?: string }>()({ method: 'GET', path: '/users/page' }),
    health: new Request<Record<string, never>, { ok: boolean }>({ method: 'GET', path: '/health' }),
  },
})

async function main() {
  const r = await api.getUser({ id: '1' })
  if (r.error) {
    const e: ApiError = r.error
    console.log(e.kind, e.status)
  } else {
    const name: string = r.data.name
    console.log(name)
  }
  const options: CallOptions = { timeout: 1_000 }
  await api.search({ q: 'a' }, options)
  await api.health()
  const h: Record<string, string> = api.getUser.getHeaders()
  console.log(h)

  // withHeaders: same type as the original
  const who: WithHeadersOptions = { dedupe: false }
  const user: typeof api = withHeaders(api, { cookie: 's=1' }, who)
  const me = await user.getUser({ id: '2' })
  console.log(me.data?.name)

  // keyof the client is still just its endpoints (the 5.3.0 brand decision)
  type Results = { [K in keyof typeof api]: Awaited<ReturnType<(typeof api)[K]>> }
  const ok: Results['health']['data'] = null
  console.log(ok)

  for await (const page of paginate<{ cursor?: string }, Page>(api.list, {}, { next: p => (p.data.next ? { cursor: p.data.next } : null) })) {
    console.log(page.data?.items.length)
  }
  const pollEvery: PollOptions = { every: 5_000 }
  const stop = poll(api.health, {}, res => console.log(res.data?.ok), pollEvery)
  stop()
  const done = await pollUntil(api.health, {}, { every: 1_000, until: res => res.data.ok })
  console.log(done.error?.kind)
  // params as a function of the last success (5.5.0): P must still come from the endpoint
  const stopFeed = poll(api.list, last => ({ cursor: last?.data.next ?? undefined }), res => console.log(res.data?.items.length), pollEvery)
  stopFeed()
  // @ts-expect-error — `cursor` is a string
  poll(api.list, last => ({ cursor: last?.data.items.length }), () => {}, pollEvery)
  // @ts-expect-error — `after` is not a param of api.list
  poll(api.list, () => ({ after: 'x' }), () => {}, pollEvery)
  // a PollParams value, as a wrapper forwards it
  const forward = <P extends object, R>(ep: Pollable<P, R>, p: PollParams<P, R>) => poll(ep, p, () => {}, pollEvery)
  forward(api.list, last => ({ cursor: last?.data.next ?? undefined }))()

  const opUser = new Operation<{ id: string }, { user: User }>({ operation: gql`query U($id: ID!) { user(id: $id) { id name } }` })
  const flat = createGraphQL({ endpoint: 'https://api.example.com/graphql', operations: { opUser } })
  const g = await withHeaders(flat, { authorization: 'Bearer t' }).opUser({ id: '1' })
  console.log(g.data?.user.name)
  const split = createGraphQL({ endpoint: '/graphql', queries: { opUser }, mutations: { save: opUser } })
  await withHeaders(split, {}).query.opUser({ id: '1' })
  await withHeaders(split.query, {}).opUser({ id: '1' })

  const mock = mockFetch({ 'GET /users/:id': jsonResponse({ id: '1', name: 'Ada' }) })
  mock.install(); mock.restore()
  const s: Result<User> = successResult({ id: '1', name: 'Ada' })
  const f: Result<User> = errorResult(404)
  const t: Result<User> = errorResult({ kind: 'timeout', request: { name: 'getUser' } })
  console.log(s, f, t)

  // a definition that declares errors is still a Request<P, R>
  const withErrors = defineRequest<User, { id: string }>()({ method: 'PUT', path: '/users/:id', errors: { conflict: 409, notFound: 404 } })
  const asRequest: Request<{ id: string }, User> = withErrors
  console.log(asRequest, createApi({ baseUrl: '/', requests: { withErrors } }))

  const cfg: RequestConfig = { method: 'GET', path: '/x', errors: { conflict: 409 } }
  const declared: string | undefined = f.error?.code
  const declaredPayload: unknown = f.error?.payload
  console.log(declared, declaredPayload)
  // liaise/server: a handler's context and what it may return
  const hctx: HandlerContext = { request: new globalThis.Request('https://api.example.com/'), signal: new AbortController().signal }
  const hres: HandlerResult<User, 'conflict'> = { data: { id: '1', name: 'Ada' }, status: 201 }
  const hfail: HandlerResult<User, 'conflict'> = { error: { code: 'conflict', payload: { reason: 'taken' } } }
  // @ts-expect-error — 'gone' is not a declared code
  const hbad: HandlerResult<User, 'conflict'> = { error: { code: 'gone' } }
  console.log(hctx, hres, hfail, hbad)
  // implement: the input schema and the handler are checked against the definition
  type SaveUser = { id: string; name: string }
  const saveUser = defineRequest<User, SaveUser>()({ method: 'PUT', path: '/users/:id', errors: { conflict: 409 } })
  const schemaOf = <T>(): StandardSchemaV1<T> => ({ '~standard': { version: 1, vendor: 'use', validate: value => ({ value: value as T }) } })
  const saveRoute: Route = implement(saveUser, { input: schemaOf<SaveUser>() }, async (input, c) =>
    c.signal.aborted ? { error: { code: 'conflict' } } : { data: { id: input.id, name: input.name } })
  // @ts-expect-error — the schema has no `name`
  implement(saveUser, { input: schemaOf<{ id: string }>() }, () => ({ data: { id: '1', name: 'Ada' } }))
  const tagUser = defineRequest<User, { name: string; tag?: string }>()({ method: 'PUT', path: '/users/:id' })
  // @ts-expect-error — the schema has no optional `tag`, so the server would drop it
  implement(tagUser, { input: schemaOf<{ id: string; name: string }>() }, () => ({ data: { id: '1', name: 'Ada' } }))
  // @ts-expect-error — tagUser declares no errors, so there is no payload to describe
  implement(tagUser, { errors: { conflict: schemaOf<{ id: string }>() } }, () => ({ data: { id: '1', name: 'Ada' } }))
  // @ts-expect-error — `gone` is not a declared code
  implement(saveUser, {}, () => ({ error: { code: 'gone' } }))
  console.log(saveRoute.method, saveRoute.path)
  // A declared code needs no `as const` in any handler form the docs show
  const getUser = defineRequest<User, { id: string }>()({ method: 'GET', path: '/users/:id', errors: { unknownUser: 404 } })
  const users = new Map<string, User>()
  const byId = schemaOf<{ id: string }>()
  implement(getUser, { input: byId }, ({ id }) => {
    const found = users.get(id)
    return found ? { data: found } : { error: { code: 'unknownUser' } }
  })
  implement(getUser, { input: byId }, ({ id }) => {
    const found = users.get(id)
    if (found === undefined) return { error: { code: 'unknownUser', payload: { id } } }
    return { data: found }
  })
  implement(getUser, { input: byId }, ({ id }) => ({ error: { code: 'unknownUser', payload: { id } } }))
  implement(saveUser, { input: schemaOf<SaveUser>() }, input =>
    input.name === 'stale' ? { error: { code: 'conflict', payload: { id: input.id } } } : { data: input })
  // A core's Result, the client's own shape with the other side null, returned as it is
  type CoreResult<T, C extends string> = { data: T; error: null } | { data: null; error: { code: C; payload?: unknown } }
  const coreSave = (input: SaveUser): CoreResult<User, 'conflict'> =>
    input.name === 'stale' ? { data: null, error: { code: 'conflict' } } : { data: input, error: null }
  implement(saveUser, { input: schemaOf<SaveUser>() }, coreSave)
  // @ts-expect-error — one side has to be null or absent
  implement(saveUser, {}, () => ({ data: { id: '1', name: 'Ada' }, error: { code: 'conflict' } }))
  // mount: implemented routes as one fetch handler
  const mountOptions: MountOptions = { basePath: '/api', onError: (error, { request, route }) => console.log(error, request.url, route.method, route.path) }
  const serve: (request: globalThis.Request) => Promise<Response> = mount([saveRoute], mountOptions)
  // fetchFrom: the mounted handler as a fetch for the client
  console.log(createApi({ baseUrl: 'https://api.test', requests: {}, fetch: fetchFrom(serve) }))
  console.log(serve)
  const ac: Partial<ApiConfig<Record<string, never>>> = { baseUrl: '/' }
  const fo: FetchOptions = { keepalive: true }
  const po: PaginateOptions<{ cursor?: string }, Page> = { next: () => null }
  console.log(cfg, ac, fo, po)
  type Schema = StandardSchemaV1<User>
  const _schema: Schema | undefined = undefined
  console.log(_schema)

  // ParamsOf: each field's input type, or its output type where the input is unknown (a coerced field)
  type Query = { since: number; q: string; limit: number }
  type QueryInput = {
    readonly '~standard': {
      readonly version: 1
      readonly vendor: string
      readonly validate: (value: unknown) => { readonly value: Query }
      readonly types?: { readonly input: { since: unknown; q: string; limit?: number }; readonly output: Query }
    }
  }
  const params: ParamsOf<QueryInput> = { since: 1, q: 'x' }
  // @ts-expect-error — since takes the output type, a number
  const badParams: ParamsOf<QueryInput> = { since: '1', q: 'x' }
  console.log(params, badParams)
}
main()

// compile errors that must stay errors
// @ts-expect-error a single endpoint is not a client
withHeaders(api.getUser, {})
// @ts-expect-error a number is not a client
withHeaders(42, {})
