// =============================================================================
// server.ts — the `liaise/server` entry: endpoint definitions as a fetch handler
// =============================================================================
//
// Server side only: nothing reachable from src/index.ts imports this file (rule E-1).
// Uses web-standard `Request` and `Response` only, so it runs on any runtime.
// =============================================================================

import type { Request as Definition } from './request.js'
import type { StandardSchemaV1, InferOutput, ParamsOf } from './types.js'
import { compileRoute } from './utils/route-match.js'
import type { CompiledRoute } from './utils/route-match.js'

/** What a handler receives next to its input: the raw web request and its abort signal. */
export interface HandlerContext {
  request: globalThis.Request
  signal: AbortSignal
}

/**
 * What a handler returns: `data` (a 2xx `status`, default 200), or a declared `error`.
 * `headers` are added to the response.
 */
export type HandlerResult<R, C extends string> =
  | { data: R; status?: number; headers?: HeadersInit }
  | { error: { code: C; payload?: unknown }; headers?: HeadersInit }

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

type Unreadable = FormData | Blob | ArrayBuffer | ArrayBufferView | URLSearchParams | ReadableStream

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

type Matches<Q, P> = Same<Q, PathFieldsAs<P, Q>>

/**
 * `unknown` when the input schema fits the definition's params, else a marker property
 * that TypeScript reports as missing, with the reason in its name (defineRequest's guards
 * do the same). Fits: no schema, or `ParamsOf<S>` and `P` assignable both ways, with a
 * path param's field taking the schema's string or number.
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
 *
 * @example
 * ```ts
 * const saveNoteRoute = implement(saveNote, { input: saveNoteInput }, async (input, ctx) =>
 *   input.since < current ? { error: { code: 'conflict' } } : { data: await store.save(input) })
 * ```
 */
export function implement<P extends object, R, E extends string, S extends StandardSchemaV1<any> | undefined = undefined>(
  definition: Definition<P, R, E>,
  schemas: { input?: S; errors?: Partial<Record<Fixed<E>, StandardSchemaV1<any>>> } & InputGuard<S, P>,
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
