// =============================================================================
// server-input.ts — read a route's input from an incoming web Request
// =============================================================================
//
// Server side only. Builds the flat object a client sent (path params plus the
// query or the JSON body, as the definition's `shouldSerializeAsQuery` says) and
// validates it. Never throws: every failure is a ready-made Response.
// =============================================================================

import type { Request as Definition } from '../request.js'
import type { StandardSchemaV1 } from '../types.js'
import { runSchema } from './validate.js'

export type InputResult =
  | { ok: true; value: unknown }
  // `error` is set only for a failure that is the server's own bug, so the caller can report it.
  | { ok: false; response: Response; error?: unknown }

function fail(status: number, body: unknown, error?: unknown): InputResult {
  const response = new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  return error === undefined ? { ok: false, response } : { ok: false, response, error }
}

const notJson = (message: string) => fail(400, { code: 'invalid', payload: { issues: [{ message }] } })

const isJson = (type: string | null) => /^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(type ?? '')

// A repeated key becomes an array, a single one stays a string. The template's own pairs
// ('/items/search?kind=fast') belong to the route, not the caller, so they are left out.
function queryObject(params: URLSearchParams, fixed: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key)
    for (const value of fixed.getAll(key)) {
      const at = values.indexOf(value)
      if (at !== -1) values.splice(at, 1)
    }
    if (values.length) out[key] = values.length === 1 ? values[0] : values
  }
  return out
}

export async function readInput(
  definition: Definition<any, any, any>,
  request: globalThis.Request,
  pathParams: Record<string, string>,
  input: StandardSchemaV1 | undefined,
  fixed = new URLSearchParams(),
): Promise<InputResult> {
  let fields: Record<string, unknown> = {}
  if (definition.shouldSerializeAsQuery) {
    fields = queryObject(new URL(request.url).searchParams, fixed)
  } else {
    let text: string
    try {
      text = await request.text()
    } catch {
      return notJson('Body could not be read')
    }
    // No body at all is fine whatever its type: the path params stand alone.
    if (text !== '') {
      if (!isJson(request.headers.get('content-type'))) return fail(415, { code: 'unsupported' })
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        return notJson('Body is not JSON')
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return notJson('Body is not a JSON object')
      fields = parsed as Record<string, unknown>
    }
  }
  // matchRoute's object has no prototype; a schema or handler gets an ordinary one. Path wins.
  const value = { ...fields, ...pathParams }
  if (!input) return { ok: true, value }

  try {
    const outcome = await runSchema(input, value)
    if (outcome.ok) return { ok: true, value: outcome.value }
    const issues = outcome.issues.map(({ message, path }) => {
      const keys = path?.map(part => {
        const key = typeof part === 'object' ? part.key : part
        return typeof key === 'symbol' ? String(key) : key
      })
      return keys ? { message, path: keys } : { message }
    })
    return fail(400, { code: 'invalid', payload: { issues } })
  } catch (error) {
    // A validator that throws is the server's bug, not the caller's.
    return fail(500, { code: 'internal' }, error ?? new Error('The input schema threw'))
  }
}
