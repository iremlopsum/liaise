// =============================================================================
// server-output.ts — turn a handler's result into a web Response
// =============================================================================
//
// Server side only. Never throws or rejects: a result that is a handler bug
// (wrong shape, undeclared error, bad status, data that can't be sent) comes
// back as a ServerFault for the caller to turn into INTERNAL and `onError`.
// =============================================================================

import type { Request as Definition } from '../request.js'
import type { StandardSchemaV1 } from '../types.js'
import { runSchema } from './validate.js'

/** A handler bug, as the `Error` `onError` gets: `message` is the reason, `cause` what lay under it. */
export class ServerFault extends Error {
  // ES2020's lib has no Error `cause`, and `new Error(message, { cause })` is newer than that target.
  declare readonly cause?: unknown

  constructor(readonly reason: string, cause?: unknown) {
    super(reason)
    this.name = 'ServerFault'
    if (cause !== undefined) this.cause = cause
  }
}

/** The only body a client ever sees for a server-side failure: nothing about the cause. */
export const INTERNAL = (): Response =>
  new Response('{"code":"internal"}', { status: 500, headers: { 'content-type': 'application/json' } })

const own = (object: object | undefined, key: string): boolean =>
  object !== undefined && Object.prototype.hasOwnProperty.call(object, key)

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// The body and its default content type, by responseType. Throws on data that doesn't fit.
function encode(responseType: string | undefined, data: unknown): { body: BodyInit | null; type: string | null } {
  switch (responseType) {
    case 'none':
      return { body: null, type: null }
    case 'text':
      if (typeof data !== 'string') throw new TypeError('data must be a string for responseType "text"')
      return { body: data, type: 'text/plain; charset=utf-8' }
    case 'blob':
      if (!(data instanceof Blob)) throw new TypeError('data must be a Blob for responseType "blob"')
      return { body: data, type: data.type || 'application/octet-stream' }
    case 'arrayBuffer':
      if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) {
        throw new TypeError('data must be an ArrayBuffer for responseType "arrayBuffer"')
      }
      return { body: data as BodyInit, type: 'application/octet-stream' }
    case 'formData':
      // `new Response(formData)` adds the multipart type and its boundary itself.
      if (!(data instanceof FormData)) throw new TypeError('data must be FormData for responseType "formData"')
      return { body: data, type: null }
    default:
      return { body: jsonBody(data), type: 'application/json' }
  }
}

// JSON.stringify returns undefined (not a throw) for undefined, a function or a symbol.
function jsonBody(value: unknown): string {
  const text = JSON.stringify(value)
  if (text === undefined) throw new TypeError('data is not JSON-serializable')
  return text
}

function build(status: number, body: BodyInit | null, type: string | null, extra: HeadersInit | undefined): Response {
  const headers = new Headers(extra)
  if (type !== null && !headers.has('content-type')) headers.set('content-type', type)
  return new Response(body, { status, headers })
}

export async function toResponse(
  definition: Definition<any, any, any>,
  result: unknown,
  errorSchemas: Partial<Record<string, StandardSchemaV1>> | undefined,
): Promise<Response | ServerFault> {
  try {
    if (!isObject(result)) return new ServerFault('A handler must return { data } or { error }')
    // The client's own shape is allowed too, so the empty side may be null: { data, error: null }.
    const { data, error } = result
    const isError = error !== null && error !== undefined
    if (isError && data !== null && data !== undefined) return new ServerFault('A handler result has both data and error')
    if (!isError && !('data' in result)) return new ServerFault('A handler must return { data } or { error }')
    const headers = result.headers as HeadersInit | undefined

    if (!isError) {
      const status = result.status ?? (definition.config.responseType === 'none' ? 204 : 200)
      if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 299) {
        return new ServerFault(`A handler status must be 200-299, got ${String(status)}`)
      }
      const { body, type } = encode(definition.config.responseType, data)
      return build(status, body, type, headers)
    }

    if (!isObject(error) || typeof error.code !== 'string') return new ServerFault('A handler error needs a string code')
    const code = error.code
    const declared = definition.config.errors
    if (!own(declared, code)) return new ServerFault(`"${code}" is not an error this definition declares`)
    const status = declared![code]
    let payload = error.payload
    const schema = own(errorSchemas, code) ? errorSchemas![code] : undefined
    if (schema) {
      const outcome = await runSchema(schema, payload)
      if (!outcome.ok) return new ServerFault(`The payload for "${code}" does not match its schema`, outcome.issues)
      payload = outcome.value
    }
    // An undefined payload drops out of the JSON, which the client already accepts.
    return build(status, jsonBody({ code, payload }), 'application/json', headers)
  } catch (cause) {
    return new ServerFault('A handler result could not be turned into a response', cause)
  }
}
