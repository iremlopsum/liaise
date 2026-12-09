// =============================================================================
// testing.ts — framework-agnostic fetch mock for testing consumers of liaise
// =============================================================================
//
// This is a separate entry point (`liaise/testing`), not part of
// the core barrel. It gives consumers a `fetch` stub with route matching so
// they can exercise their own code against the real library pipeline — URL
// building, path substitution, header merging, body serialization, response
// parsing, and their own middleware — instead of re-deriving
// `vi.stubGlobal('fetch', ...)` boilerplate and getting the `Result` shape
// subtly wrong.
//
// Deliberately has zero test-runner dependency: `mock.fetch` is a plain
// function the consumer installs however their runner prefers. Mocking at the
// `fetch` boundary (rather than stubbing an api method to return a canned
// Result) is the point — a test that passes while a `path: '/users/:userId'`
// typo ships is not doing its job.
// =============================================================================

import { createSuccessResult, createErrorResult, createNetworkErrorResult, ApiError } from './result.js'
import type { Result, SuccessResult, ErrorResult, OperationType, FetchFunction } from './types.js'

/** A JSON response with the right content-type, for use as a route value. */
export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  return new Response(body === null ? '' : JSON.stringify(body), { ...init, headers })
}

/**
 * A `fetch` that calls a handler in-process, so a client and the server built from the
 * same definitions can be tested together with no port. Pass it as the client's `fetch`.
 * A handler that rejects makes the fetch reject, which the client reports as a network error.
 *
 * ```ts
 * const api = createApi({ baseUrl: 'https://api.test', requests, fetch: fetchFrom(mount(routes)) })
 * ```
 */
export function fetchFrom(handler: (request: globalThis.Request) => Promise<Response>): FetchFunction {
  return async (url, init) => {
    // A relative baseUrl gives a relative URL, which the Request constructor refuses.
    const absolute = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : new URL(url, 'http://localhost').href
    const sent: RequestInit = { ...init }
    // Node's Request refuses a stream body without duplex.
    if (typeof ReadableStream !== 'undefined' && sent.body instanceof ReadableStream) {
      ;(sent as RequestInit & { duplex: 'half' }).duplex = 'half'
    }
    return handler(new Request(absolute, sent))
  }
}

export interface RouteContext {
  params: Record<string, string>
  request: Request
}

export type RouteHandler = (ctx: RouteContext) => Response | Promise<Response>
export type RouteValue = Response | RouteHandler | Array<Response | RouteHandler>

export interface RecordedCall {
  method: string
  url: string
  headers: Headers
  body: unknown
  /** The init `fetch` received, copied, so a test can check `credentials`, `keepalive` and the rest. `{}` when there was none. */
  init: RequestInit
}

interface ParsedRoute {
  key: string
  method: string
  segments: string[]
  value: RouteValue
  cursor: number
}

/**
 * Matches one path against a route's segments, returning the captured
 * `:token` params or null. Split-and-compare rather than a regex, so there is
 * no lookbehind and no escaping question for keys containing metacharacters.
 */
function matchPath(routeSegments: string[], pathname: string): Record<string, string> | null {
  const actual = pathname.split('/').filter(Boolean)
  if (actual.length !== routeSegments.length) return null

  const params: Record<string, string> = {}
  for (let i = 0; i < routeSegments.length; i++) {
    const expected = routeSegments[i]
    if (expected.startsWith(':')) {
      params[expected.slice(1)] = decodeURIComponent(actual[i])
    } else if (expected !== actual[i]) {
      return null
    }
  }
  return params
}

/**
 * Settles with `pending`, unless `signal` aborts first — then rejects with
 * `signal.reason`, which is exactly what real `fetch` rejects with. The
 * listener is removed either way, so a long-lived signal reused across many
 * calls does not collect one per call.
 */
function abortable<T>(pending: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return pending
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    pending.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (err: unknown) => { signal.removeEventListener('abort', onAbort); reject(err) }
    )
  })
}

/**
 * A `fetch` stub that routes by `"METHOD /path"`, with `:token` capture.
 *
 * Stubs at the fetch boundary rather than the api boundary on purpose: URL
 * building, path substitution, header merging, body serialization, response
 * parsing and the consumer's own middleware all stay live. A test that passes
 * while a `path: '/users/:userId'` typo ships is not doing its job.
 *
 * Framework-agnostic — `fetch` is a plain function, so install it whichever
 * way your runner prefers.
 *
 * Honours `init.signal` as real `fetch` does: an already-aborted signal
 * rejects with its `reason`, and so does one that aborts while a handler is
 * still pending. That is what lets a consumer test their own timeout and
 * cancellation handling through the stub. An aborted call is still recorded
 * in `calls` and counted by `callCount`, but does not advance a response
 * sequence.
 */
export function mockFetch(routes: Record<string, RouteValue>) {
  const parsed: ParsedRoute[] = Object.entries(routes).map(([key, value]) => {
    const spaceAt = key.indexOf(' ')
    if (spaceAt === -1) {
      // Fail loudly, in this module's usual style. Without this, indexOf
      // returns -1 and the slices silently produce method `key.slice(0, -1)`
      // ("/USER" for "/users") and a path from `key.slice(0)` — a route that
      // can never match anything, and a test that fails with "no route
      // matched" pointing at the request rather than at the typo'd key.
      throw new Error(
        `mockFetch: route key "${key}" must be "METHOD /path" — ` +
        `an HTTP method, a space, then the path (e.g. "GET /users/:id").`
      )
    }
    return {
      key,
      method: key.slice(0, spaceAt).toUpperCase(),
      segments: key.slice(spaceAt + 1).split('/').filter(Boolean),
      value,
      cursor: 0,
    }
  })

  const calls: RecordedCall[] = []
  const matchedKeys: string[] = []
  let previousFetch: typeof globalThis.fetch | undefined
  let installed = false

  const resolveValue = (route: ParsedRoute): Response | RouteHandler => {
    if (!Array.isArray(route.value)) return route.value
    if (route.value.length === 0) {
      // Fail loudly, in this module's usual style — an empty array would
      // otherwise fall through to `undefined.clone()` below and throw a bare
      // TypeError that sends the test author hunting in the wrong place.
      throw new Error(`mockFetch: route "${route.key}" has an empty response array.`)
    }
    // The final entry repeats once the sequence is exhausted.
    const index = Math.min(route.cursor, route.value.length - 1)
    route.cursor++
    return route.value[index]
  }

  const mockedFetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const method = (init.method ?? 'GET').toUpperCase()
    const pathname = url.startsWith('http') ? new URL(url).pathname : url.split('?')[0]

    calls.push({
      method,
      url,
      headers: new Headers(init.headers),
      body: init.body ?? null,
      init: { ...init },
    })

    const signal = init.signal

    for (const route of parsed) {
      if (route.method !== method) continue
      const params = matchPath(route.segments, pathname)
      if (!params) continue

      matchedKeys.push(route.key)
      // Real fetch refuses an already-aborted signal without sending. Checked
      // here, not before matching: `calls` and `matchedKeys` are parallel
      // arrays that `lastCall` indexes together, so both must get an entry.
      // Checked before `resolveValue` so it does not consume a response from a
      // sequence — no server would have seen this call.
      if (signal?.aborted) throw signal.reason
      const value = resolveValue(route)
      if (typeof value !== 'function') return value.clone()

      // The native `Request` constructor requires an absolute URL — browsers
      // resolve a relative one against the document, but Node's fetch has no
      // ambient base URL to resolve against and throws. `baseUrl: '/api'` is
      // the common case for this library, so fall back to a dummy origin for
      // construction only.
      const absoluteUrl = url.startsWith('http') ? url : new URL(url, 'http://localhost').href
      const request = new Request(absoluteUrl, init)
      // The dummy origin exists only so Node can parse a relative URL. Handlers
      // must observe the URL the caller actually used, and the same string
      // `calls[]` records — otherwise an assertion on request.url silently
      // checks a fabricated host.
      Object.defineProperty(request, 'url', { get: () => url })
      // Handlers may return a promise that stays pending (a stalled route);
      // only an abortable one lets the caller's deadline actually reach it.
      return abortable(Promise.resolve(value({ params, request })), signal)
    }

    // Fail loudly. Returning a 404 would look like a server behaviour rather
    // than a missing stub, and would send the test author hunting in the
    // wrong place.
    matchedKeys.push('')
    throw new Error(
      `mockFetch: no route matched ${method} ${url}. ` +
      `Defined routes: ${parsed.map(r => r.key).join(', ') || '(none)'}`
    )
  }

  return {
    fetch: mockedFetch as unknown as typeof globalThis.fetch,
    calls,
    callCount: (key: string): number => matchedKeys.filter(k => k === key).length,
    lastCall: (key: string): RecordedCall | undefined => {
      for (let i = matchedKeys.length - 1; i >= 0; i--) {
        if (matchedKeys[i] === key) return calls[i]
      }
      return undefined
    },
    install(): void {
      // A second install would capture the mock itself as "previous" and lose
      // the real fetch for good, so installing twice is a no-op.
      if (installed) return
      previousFetch = globalThis.fetch
      installed = true
      globalThis.fetch = mockedFetch as unknown as typeof globalThis.fetch
    },
    restore(): void {
      // Restoring without a matching install would clobber whatever is there
      // now with a stale value we never owned.
      if (!installed) return
      globalThis.fetch = previousFetch as typeof globalThis.fetch
      installed = false
    },
  }
}

// The `SuccessResult<T>` / `ErrorResult<T>` locals below (rather than `Result<T>`)
// are what make a future `Result` change fail loudly here — that's enforced by
// `npm run typecheck` (tsc over src/), not by tests/types.test-d.ts, which
// asserts the public `Result<T>` contract these builders still expose.

/**
 * A success `Result`, for consumers stubbing at the api level.
 *
 * Worth using rather than hand-rolling `{ data, error: null, ... }`: 3.0.0
 * turns `Result` into a discriminated union where `response` is non-null on
 * success, so a hand-rolled literal breaks on that upgrade and this does not.
 */
export function successResult<T>(data: T, init: ResponseInit = {}): Result<T> {
  const result: SuccessResult<T> = createSuccessResult(data, jsonResponse(data, init), async () => result)
  return result
}

/**
 * What the failed call looked like, for `error.request`. Every field is
 * optional: `method` defaults to `'GET'`, `url` to `''`, `params` to `{}` and
 * `name` to `''`, as `ApiError` does for an error built outside a call.
 */
export interface ErrorResultRequest {
  method?: string
  url?: string
  params?: unknown
  name?: string
  operationType?: OperationType
}

/**
 * The object form of `errorResult`: one member per `kind`, so a field the kind
 * can't have (a `status` on `'timeout'`, `headers` on `'network'`) is a type
 * error. Each kind gets the shape liaise itself returns for it — a `Response`
 * for `'http'` and `'parse'`, `status: 0` and `response: null` for the rest.
 */
export type ErrorResultOptions =
  | {
      kind: 'http'
      /** Defaults to 500. */
      status?: number
      statusText?: string
      /** `null` when left out, or `{ code, payload }` when `code` is given. */
      body?: unknown
      headers?: HeadersInit
      request?: ErrorResultRequest
      /** GraphQL partial data, for stubbing a GraphQL error (with `statusText: 'GraphQL Error'`). */
      partialData?: unknown
      /** A declared error's name (`RequestConfig.errors`), for `error.code`. */
      code?: string
      /** The declared error's payload, for `error.payload`. Used only with `code`. */
      payload?: unknown
    }
  | {
      kind: 'parse'
      /** A 2xx status: a body that fails to parse or validate is a success response. Defaults to 200. */
      status?: number
      statusText?: string
      /** `''` when left out: the empty-body case. */
      body?: unknown
      headers?: HeadersInit
      request?: ErrorResultRequest
    }
  | {
      kind: 'network' | 'timeout' | 'abort' | 'middleware'
      /** A default error of the matching name when left out. */
      body?: unknown
      request?: ErrorResultRequest
    }

/**
 * Statuses a `Response` can't have a body with: `new Response('', { status: 204 })`
 * throws a TypeError. 101 and 103 aren't here because a `Response` can't have
 * them at all.
 */
const NULL_BODY_STATUSES = new Set([204, 205, 304])

/**
 * The body liaise's own errors carry for a kind with no response.
 *
 * Plain `Error`s with a `name`, never `DOMException`, for the reason
 * `src/utils/timeout.ts` gives: Hermes (React Native) has no `DOMException`,
 * and liaise's own timeout reason is built the same way there. A fresh object
 * per call, so one test can't change another's body.
 */
function defaultBody(kind: 'network' | 'timeout' | 'abort' | 'middleware'): Error {
  if (kind === 'network') return new TypeError('Failed to fetch')
  const error = new Error(
    kind === 'timeout' ? 'The operation timed out.'
      : kind === 'abort' ? 'This operation was aborted'
        : 'middleware failed'
  )
  if (kind !== 'middleware') error.name = kind === 'timeout' ? 'TimeoutError' : 'AbortError'
  return error
}

/**
 * An error `Result`, for consumers stubbing at the api level.
 *
 * `errorResult(404, body)` builds a `kind: 'http'` error with that status, as
 * it always has. `errorResult(0)` builds a `'network'` error: status 0 means
 * "no response" everywhere in liaise. A status a `Response` can't have a body
 * with (204, 205, 304) gets a `Response` with none; `error.body` still holds
 * what was passed.
 *
 * `errorResult({ kind, ... })` builds any kind — `'timeout'`, `'network'`,
 * `'abort'`, `'parse'`, `'middleware'` or `'http'` — in the shape liaise
 * returns for it. See `ErrorResultOptions`.
 *
 * @example
 * ```ts
 * errorResult(404, { message: 'not found' })
 * errorResult({ kind: 'timeout' })
 * errorResult({ kind: 'http', status: 409, code: 'conflict', payload, request: { name: 'saveNote' } })
 * ```
 */
export function errorResult<T>(status: number, body?: unknown): Result<T>
export function errorResult<T>(options: ErrorResultOptions): Result<T>
export function errorResult<T>(statusOrOptions: number | ErrorResultOptions, body?: unknown): Result<T> {
  const options: ErrorResultOptions =
    typeof statusOrOptions !== 'number' ? statusOrOptions
      // Positional 0: the given body, or the network default when there is none.
      : statusOrOptions === 0 ? { kind: 'network', body }
        // Positional HTTP: `null` when left out, as before.
        : { kind: 'http', status: statusOrOptions, body: body === undefined ? null : body }

  const request = { method: 'GET', url: '', params: {}, ...options.request }

  if (options.kind === 'http' || options.kind === 'parse') {
    const status = options.status ?? (options.kind === 'http' ? 500 : 200)
    const statusText = options.statusText ?? ''
    const code = options.kind === 'http' ? options.code : undefined
    const payload = options.kind === 'http' ? options.payload : undefined
    // A declared error's body is the wire format the server sends, unless one is given.
    const errorBody = options.body !== undefined ? options.body
      : code !== undefined ? { code, payload }
        : options.kind === 'http' ? null : ''
    const headers = new Headers(options.headers)
    const response = NULL_BODY_STATUSES.has(status)
      ? new Response(null, { status, statusText, headers })
      : jsonResponse(errorBody, { status, statusText, headers })
    const error = new ApiError({
      kind: options.kind,
      status,
      statusText,
      body: errorBody,
      headers,
      request,
      ...(options.kind === 'http' && options.partialData !== undefined ? { partialData: options.partialData } : {}),
      ...(code !== undefined ? { code, payload } : {}),
    })
    const result: ErrorResult<T> = createErrorResult<T>(error, response, async () => result)
    return result
  }

  const error = new ApiError({
    kind: options.kind,
    status: 0,
    statusText: '',
    body: options.body !== undefined ? options.body : defaultBody(options.kind),
    headers: new Headers(),
    request,
  })
  const result: ErrorResult<T> = createNetworkErrorResult<T>(error, async () => result)
  return result
}
