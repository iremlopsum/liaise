// =============================================================================
// server.ts — the `liaise/server` entry: endpoint definitions as a fetch handler
// =============================================================================
//
// Server side only: nothing reachable from src/index.ts imports this file (rule E-1).
// Uses web-standard `Request` and `Response` only, so it runs on any runtime.
// =============================================================================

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
