// =============================================================================
// route-match.ts — Match a request path against an endpoint's path template
// =============================================================================
//
// Server side only: nothing reachable from src/index.ts imports this file.
// The grammar is the one buildUrl fills (PATH_TOKEN), so a URL the client built
// for a template always matches that template here.
// =============================================================================

import { PATH_TOKEN } from './path-params.js'

/** A compiled route. Only these four fields are part of the contract. */
export interface CompiledRoute {
  /** Upper-case HTTP method. */
  method: string
  /** The template with a trailing slash removed. */
  template: string
  /** How many path segments have no `:name` token; a higher count is more specific. */
  literals: number
  /** How many fixed query pairs the template carries; on a tie in `literals`, more is more specific. */
  queryPairs: number
}

type Segment = { literal: string } | { name: string; suffix: string }

interface Parts {
  segments: Segment[]
  query: URLSearchParams
}

// Kept out of CompiledRoute so the exported shape stays opaque.
const parts = new WeakMap<CompiledRoute, Parts>()

const dropTrailingSlash = (path: string) => (path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path)

// Literal text as it reads in request.url's pathname, which the URL parser percent-encodes.
function asInUrl(text: string): string {
  if (!text) return text
  try {
    return new URL(`/${text}`, 'http://x').pathname.slice(1)
  } catch {
    return text
  }
}

// The same grammar without the `g` flag: exec on the shared global PATH_TOKEN would leave its
// lastIndex behind for the next caller.
const TOKEN = new RegExp(PATH_TOKEN.source)

function compileSegment(text: string): Segment {
  const token = TOKEN.exec(text)
  // A token starts the segment, so what follows its name is literal text.
  if (!token || token.index !== 0) return { literal: asInUrl(text) }
  return { name: token[2], suffix: asInUrl(text.slice(token[0].length)) }
}

/**
 * Compiles an endpoint's method and path template (which may carry a fixed query
 * string, e.g. '/items/bulk?dryRun=false') into a route for `matchRoute`.
 */
export function compileRoute(method: string, template: string): CompiledRoute {
  const at = template.indexOf('?')
  const bare = at === -1 ? template : template.slice(0, at)
  // The client adds a missing leading slash (joinUrl), so the matcher does too.
  const path = dropTrailingSlash(bare.startsWith('/') ? bare : `/${bare}`)
  const query = new URLSearchParams(at === -1 ? '' : template.slice(at + 1))
  // The first piece is the empty text before the leading '/'; it is not a segment.
  const segments = path.split('/').slice(1).map(compileSegment)
  const route: CompiledRoute = {
    method: method.toUpperCase(),
    template: path + (at === -1 ? '' : template.slice(at)),
    literals: segments.filter(segment => 'literal' in segment).length,
    queryPairs: [...query].length,
  }
  parts.set(route, { segments, query })
  return route
}

/**
 * The decoded path params when `pathname` and `query` match the route, else `null`.
 * Never throws: a malformed '%' escape in a captured value is a non-match.
 */
export function matchRoute(route: CompiledRoute, pathname: string, query: URLSearchParams): Record<string, string> | null {
  const compiled = parts.get(route)
  if (!compiled) return null

  // Split on '/' before decoding, so an encoded '%2F' in a value stays inside its segment.
  const raw = dropTrailingSlash(pathname).split('/').slice(1)
  if (raw.length !== compiled.segments.length) return null

  // No prototype: a param named 'constructor' or '__proto__' is an ordinary key.
  const params: Record<string, string> = Object.create(null)
  for (let i = 0; i < raw.length; i++) {
    const segment = compiled.segments[i]
    const text = raw[i]
    if ('literal' in segment) {
      if (text !== segment.literal) return null
      continue
    }
    if (!text.endsWith(segment.suffix) || text.length === segment.suffix.length) return null
    let value: string
    try {
      value = decodeURIComponent(text.slice(0, text.length - segment.suffix.length))
    } catch {
      return null
    }
    // A name used twice ('/orgs/:id/members/:id') must carry one value.
    if (segment.name in params && params[segment.name] !== value) return null
    params[segment.name] = value
  }

  for (const [key, value] of compiled.query) {
    if (!query.getAll(key).includes(value)) return null
  }
  return params
}

/** The template's own fixed query pairs, which `matchRoute` requires of every request. */
export function fixedQuery(route: CompiledRoute): URLSearchParams {
  return parts.get(route)?.query ?? new URLSearchParams()
}

/** Method plus normalized template with param names erased, for the duplicate check. */
export function routeKey(route: CompiledRoute): string {
  const compiled = parts.get(route)
  const path = compiled
    ? '/' + compiled.segments.map(segment => ('literal' in segment ? segment.literal : `:${segment.suffix}`)).join('/')
    : route.template
  // Sorted, because '?x=1&y=2' and '?y=2&x=1' match the same requests.
  const query = compiled ? [...compiled.query].map(pair => new URLSearchParams([pair]).toString()).sort().join('&') : ''
  return `${route.method} ${path}${query ? `?${query}` : ''}`
}
