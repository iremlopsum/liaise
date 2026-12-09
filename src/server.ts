// =============================================================================
// server.ts — the `liaise/server` entry: endpoint definitions as a fetch handler
// =============================================================================
//
// Server side only: nothing reachable from src/index.ts imports this file (rule E-1).
// Uses web-standard `Request` and `Response` only, so it runs on any runtime.
// =============================================================================

import type { Request as Definition } from './request.js'
import type { StandardSchemaV1, InferOutput, ParamsOf } from './types.js'
import { compileRoute, fixedQuery, matchRoute, routeKey } from './utils/route-match.js'
import type { CompiledRoute } from './utils/route-match.js'
import { readInput } from './utils/server-input.js'
import { toResponse, ServerFault, INTERNAL } from './utils/server-output.js'

/** What a handler receives next to its input: the raw web request and its abort signal. */
export interface HandlerContext {
  request: globalThis.Request
  signal: AbortSignal
}

/**
 * What a handler returns: `data` (a 2xx `status`, default 200), or a declared `error`.
 * The other side may be `null`, so the client's own `{ data, error }` shape can be returned
 * as it is. Both sides non-null is a handler bug. `headers` are added to the response.
 */
export type HandlerResult<R, C extends string> =
  | { data: R; error?: null; status?: number; headers?: HeadersInit }
  | { data?: null; error: { code: C; payload?: unknown }; headers?: HeadersInit }

/** A definition bound to its server schemas and handler, ready for `mount`. */
export interface Route {
  /** The definition's method. */
  readonly method: string
  /** The definition's path template. */
  readonly path: string
}

// Non-enumerable, so a spread or JSON copy of a route carries none of it and mount can't be fooled.
const ROUTE = Symbol.for('liaise.route')

/** What `mount` reads from a route. `compiled` is null when the definition couldn't be read. */
interface RouteParts {
  compiled: CompiledRoute | null
  definition: Definition<any, any, any>
  input: StandardSchemaV1<any> | undefined
  errors: Partial<Record<string, StandardSchemaV1<any>>> | undefined
  handler: (input: any, ctx: HandlerContext) => unknown
}

// Keeps the handler's return out of inference, so R and E come from the definition alone:
// a handler returning less than R would otherwise widen R to match (no NoInfer before TS 5.4).
type Fixed<T> = [T][T extends any ? 0 : never]

type Unreadable = FormData | Blob | ArrayBuffer | ArrayBufferView | URLSearchParams | ReadableStream | readonly unknown[]

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false

// Request<P> doesn't record which keys came from the path, so this takes every field typed
// exactly `string | number`, which is what PathParams gives a token the extras don't name.
// A path value arrives as a string, so a schema field of string, number or both is right for it.
type PathFieldsAs<P, Q> = {
  [K in keyof P]: Same<P[K], string | number> extends true
    ? K extends keyof Q
      ? true extends Same<Q[K], string> | Same<Q[K], number> | Same<Q[K], string | number> ? Q[K] : P[K]
      : P[K]
    : P[K]
}

// Mutual assignability lets a schema leave out an optional field the client can send, which the
// server would then drop, so every named key of P must be in Q too. An index signature
// (`Record<string, never>` for no params) names no field and skips this.
type Matches<Q, P> = [string extends keyof P ? never : keyof P] extends [keyof Q] ? Same<Q, PathFieldsAs<P, Q>> : false

/**
 * `unknown` when the input schema fits the definition's params, else a marker property
 * that TypeScript reports as missing, with the reason in its name (defineRequest's guards
 * do the same). Fits: no schema, or `ParamsOf<S>` and `P` assignable both ways, with every
 * field of `P` in the schema and a path param's field taking the schema's string or number.
 */
type InputGuard<S, P> =
  0 extends 1 & P ? unknown
    : [P] extends [Unreadable] ? { __paramsMustBeAPlainObject: P }
      : [S] extends [undefined] ? unknown
        : Matches<ParamsOf<S>, P> extends true ? unknown
          : { __inputSchemaDoesNotMatchTheDefinition: [ParamsOf<S>, P] }

/**
 * Binds a definition to the schemas that check what comes in and the handler that answers
 * it. The compiler holds both to the definition: `input` must describe its params (under
 * `ParamsOf`), `errors` may give a payload schema per declared name, and the handler gets
 * the validated input and may return only the definition's response type or declared codes.
 * It returns `{ data }` or `{ error }`, or the client's own `{ data, error }` with the other
 * side `null`.
 *
 * @example
 * ```ts
 * const saveNoteRoute = implement(saveNote, { input: saveNoteInput }, async (input, ctx) =>
 *   input.since < current ? { error: { code: 'conflict' } } : { data: await store.save(input) })
 * // A core that already returns { data, error: null } or { data: null, error } is returned as is:
 * const getNoteRoute = implement(getNote, { input: idInput }, ({ id }) => notes.read(id))
 * ```
 */
export function implement<P extends object, R, E extends string, S extends StandardSchemaV1<any> | undefined = undefined>(
  definition: Definition<P, R, E>,
  // With no declared errors the record would be `{}`, which takes any key without complaint.
  schemas: { input?: S; errors?: [E] extends [never] ? undefined : Partial<Record<Fixed<E>, StandardSchemaV1<any>>> } & InputGuard<S, P>,
  handler: (
    input: S extends StandardSchemaV1<any> ? InferOutput<S> : unknown,
    ctx: HandlerContext,
  ) => HandlerResult<Fixed<R>, Fixed<E>> | Promise<HandlerResult<Fixed<R>, Fixed<E>>>,
): Route {
  const route = {} as { method: string; path: string }
  const parts: RouteParts = { compiled: null, definition, input: undefined, errors: undefined, handler }
  // Never throws: from plain JS any argument can be wrong. A bad schema or handler fails each
  // request with a 500 in mount; a definition that can't be read leaves no route to match.
  try {
    const { method, path } = definition.config
    route.method = method
    route.path = path
    parts.input = schemas?.input
    parts.errors = schemas?.errors
    parts.compiled = compileRoute(method, path)
  } catch {}
  Object.defineProperty(route, ROUTE, { value: parts })
  return route
}

/** Options for `mount`. */
export interface MountOptions {
  /** A prefix the host doesn't strip (e.g. `/api`). A request outside it is a 404. */
  basePath?: string
  /**
   * Called once for each server-side failure that answers a 500: a handler that throws or
   * returns something it may not, or an input schema that throws. It gets what was thrown, or,
   * for a failure liaise detects itself, an `Error` named `ServerFault` whose message says what
   * was wrong. Nothing is printed without it.
   */
  onError?: (error: unknown, info: { request: globalThis.Request; route: { method: string; path: string } }) => void
}

const json = (status: number, body: string, headers?: Record<string, string>): Response =>
  new Response(body, { status, headers: { 'content-type': 'application/json', ...headers } })

/**
 * Turns implemented routes into one fetch handler: it matches the route, reads and validates
 * the input, runs the handler and writes the response. The handler never rejects. An unknown
 * path is a 404, a known path with another method a 405 with `Allow`, a handler bug a 500.
 * Throws a `TypeError` here, at construction, for a configuration mistake: a value that isn't a
 * route from `implement` (or one whose definition it couldn't read), two routes with the same
 * method and template, or a `basePath` that isn't a string.
 *
 * @example
 * ```ts
 * // Hono strips the mount prefix itself, so no basePath (honoMount is `mount` from 'hono/mount'):
 * app.all('/api/*', honoMount(mount([getNoteRoute, saveNoteRoute], { onError: console.error })))
 * // Bun or Deno get the full URL:
 * Bun.serve({ fetch: mount(routes, { basePath: '/api' }) })
 * Deno.serve(mount(routes, { basePath: '/api' }))
 * ```
 */
export function mount(routes: readonly Route[], options?: MountOptions): (request: globalThis.Request) => Promise<Response> {
  if (!Array.isArray(routes)) throw new TypeError('mount: routes must be an array of routes from implement()')
  const { basePath, onError } = options ?? {}
  if (basePath !== undefined && typeof basePath !== 'string') throw new TypeError('mount: basePath must be a string')

  const table: (RouteParts & { compiled: CompiledRoute })[] = []
  const seen = new Map<string, CompiledRoute>()
  routes.forEach((route, index) => {
    const parts = (route as unknown as Record<symbol, RouteParts | undefined> | null)?.[ROUTE]
    if (!parts) throw new TypeError(`mount: routes[${index}] is not a route from implement()`)
    const { compiled } = parts
    if (!compiled) throw new TypeError(`mount: routes[${index}] has a definition implement() couldn't read`)
    const key = routeKey(compiled)
    const earlier = seen.get(key)
    if (earlier) {
      throw new TypeError(`mount: ${earlier.method} ${earlier.template} and ${compiled.method} ${compiled.template} match the same requests`)
    }
    seen.set(key, compiled)
    table.push(parts as RouteParts & { compiled: CompiledRoute })
  })

  // The URL parser's spelling, so '/my api' compares equal to the pathname's '/my%20api'.
  const base = basePath ? new URL(basePath.replace(/^\/?/, '/'), 'http://x').pathname.replace(/\/+$/, '') : ''

  // A sync throw from onError lands in the handler's outer catch, which answers the same 500.
  const report = (error: unknown, request: globalThis.Request, { method, template }: CompiledRoute) => {
    const returned: unknown = onError?.(error, { request, route: { method, path: template } })
    // An async onError that throws would otherwise become an unhandled rejection.
    Promise.resolve(returned).catch(() => {})
  }

  return async request => {
    try {
      const url = new URL(request.url)
      let pathname = url.pathname
      if (base) {
        if (pathname !== base && !pathname.startsWith(`${base}/`)) return json(404, '{"code":"noRoute"}')
        pathname = pathname.slice(base.length) || '/'
      }
      const method = request.method.toUpperCase()

      let best: { parts: (typeof table)[number]; params: Record<string, string> } | undefined
      const allow = new Set<string>()
      for (const parts of table) {
        const params = matchRoute(parts.compiled, pathname, url.searchParams)
        if (!params) continue
        allow.add(parts.compiled.method)
        // Both '/notes/new' and '/notes/:id' match '/notes/new'; the more literal one wins. On a tie
        // more fixed query pairs win, so '/items/bulk?dryRun=true' beats '/items/bulk' in any order.
        const { literals, queryPairs } = parts.compiled
        const rival = best?.parts.compiled
        if (parts.compiled.method === method && (!rival || literals > rival.literals
          || (literals === rival.literals && queryPairs > rival.queryPairs))) {
          best = { parts, params }
        }
      }
      if (!best) {
        return allow.size
          ? json(405, '{"code":"methodNotAllowed"}', { allow: [...allow].sort().join(', ') })
          : json(404, '{"code":"noRoute"}')
      }

      const { definition, input, errors, handler, compiled } = best.parts
      const read = await readInput(definition, request, best.params, input, fixedQuery(compiled))
      if (!read.ok) {
        if ('error' in read) report(read.error, request, compiled)
        return read.response
      }
      let result: unknown
      try {
        result = await handler(read.value, { request, signal: request.signal })
      } catch (error) {
        report(error, request, compiled)
        return INTERNAL()
      }
      const response = await toResponse(definition, result, errors)
      if (response instanceof ServerFault) {
        report(response, request, compiled)
        return INTERNAL()
      }
      return response
    } catch {
      // A value that isn't a web Request, or an onError that threw: nothing (more) to report.
      return INTERNAL()
    }
  }
}
