import { describe, it, expect } from 'vitest'
import { z } from 'zod/v4'
import { defineRequest } from 'liaise'
import { toResponse, ServerFault, INTERNAL } from '../src/utils/server-output.js'

const getNote = defineRequest<unknown, { id: string }>()({ method: 'GET', path: '/notes/:id' })
const create = defineRequest<unknown, Record<string, never>>()({
  method: 'POST', path: '/notes', errors: { conflict: 409 },
})
const asText = defineRequest<string, Record<string, never>>()({ method: 'GET', path: '/t', responseType: 'text' })
const asBlob = defineRequest<Blob, Record<string, never>>()({ method: 'GET', path: '/b', responseType: 'blob' })
const asBuffer = defineRequest<ArrayBuffer, Record<string, never>>()({ method: 'GET', path: '/a', responseType: 'arrayBuffer' })
const asForm = defineRequest<FormData, Record<string, never>>()({ method: 'GET', path: '/f', responseType: 'formData' })
const asNone = defineRequest<void, { id: string }>()({ method: 'DELETE', path: '/n/:id', responseType: 'none' })

async function response(promise: Promise<Response | ServerFault>) {
  const value = await promise
  if (value instanceof ServerFault) throw new Error(`expected a Response, got a fault: ${value.reason}`)
  return value
}

describe('toResponse: data', () => {
  it('sends JSON data as 200 application/json', async () => {
    const res = await response(toResponse(getNote, { data: { id: 'n1' } }, undefined))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(await res.text()).toBe('{"id":"n1"}')
  })

  it('takes a 2xx status and adds the handler headers', async () => {
    const res = await response(toResponse(create, {
      data: { id: 'n1' }, status: 201, headers: { 'set-cookie': 's=1; HttpOnly' },
    }, undefined))
    expect(res.status).toBe(201)
    expect(res.headers.get('set-cookie')).toBe('s=1; HttpOnly')
    expect(res.headers.get('content-type')).toBe('application/json')
  })

  it('sends text, a blob, bytes and form data with the type each carries', async () => {
    const text = await response(toResponse(asText, { data: 'hi' }, undefined))
    expect(text.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(await text.text()).toBe('hi')

    const blob = await response(toResponse(asBlob, { data: new Blob(['x'], { type: 'image/png' }) }, undefined))
    expect(blob.headers.get('content-type')).toBe('image/png')
    expect(await blob.text()).toBe('x')

    const plain = await response(toResponse(asBlob, { data: new Blob(['x']) }, undefined))
    expect(plain.headers.get('content-type')).toBe('application/octet-stream')

    const bytes = await response(toResponse(asBuffer, { data: new Uint8Array([1, 2, 3]).buffer }, undefined))
    expect(bytes.headers.get('content-type')).toBe('application/octet-stream')
    expect(new Uint8Array(await bytes.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))

    const form = new FormData()
    form.set('a', '1')
    const multi = await response(toResponse(asForm, { data: form }, undefined))
    expect(multi.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
    expect((await multi.formData()).get('a')).toBe('1')
  })

  it('answers 204 with no body for responseType none, whatever data is', async () => {
    const res = await response(toResponse(asNone, { data: { ignored: true } }, undefined))
    expect(res.status).toBe(204)
    expect(res.headers.get('content-type')).toBeNull()
    expect(await res.text()).toBe('')
  })

  it("keeps a handler's own 2xx status for responseType none", async () => {
    for (const status of [201, 202]) {
      const res = await response(toResponse(asNone, { data: undefined, status }, undefined))
      expect(res.status).toBe(status)
      expect(await res.text()).toBe('')
    }
  })

  it('lets a handler content-type win over the default', async () => {
    const res = await response(toResponse(getNote, {
      data: { id: 'n1' }, headers: { 'Content-Type': 'application/vnd.note+json' },
    }, undefined))
    expect(res.headers.get('content-type')).toBe('application/vnd.note+json')
    const text = await response(toResponse(asText, { data: '<b>', headers: { 'content-type': 'text/html' } }, undefined))
    expect(text.headers.get('content-type')).toBe('text/html')
  })
})

describe('toResponse: declared errors', () => {
  it('answers the declared status with { code, payload } and the handler headers', async () => {
    const res = await response(toResponse(create, {
      error: { code: 'conflict', payload: { v: 7 } }, headers: { 'x-trace': 't1' },
    }, undefined))
    expect(res.status).toBe(409)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(res.headers.get('x-trace')).toBe('t1')
    expect(await res.json()).toEqual({ code: 'conflict', payload: { v: 7 } })
  })

  it('omits an undefined payload and sends the schema\'s output', async () => {
    const bare = await response(toResponse(create, { error: { code: 'conflict' } }, undefined))
    expect(await bare.text()).toBe('{"code":"conflict"}')

    const schemas = { conflict: z.object({ v: z.coerce.number() }) }
    const res = await response(toResponse(create, { error: { code: 'conflict', payload: { v: '7' } } }, schemas))
    expect(await res.json()).toEqual({ code: 'conflict', payload: { v: 7 } })
  })

  it('sends a declared error even when the definition answers 204 for data', async () => {
    const none = defineRequest<void, { id: string }>()({
      method: 'DELETE', path: '/n/:id', responseType: 'none', errors: { gone: 410 },
    })
    const res = await response(toResponse(none, { error: { code: 'gone' } }, undefined))
    expect(res.status).toBe(410)
    expect(await res.json()).toEqual({ code: 'gone' })
  })
})

describe("toResponse: the client's own { data, error } shape", () => {
  // Asserts rather than throws, so a fault fails the test as an AssertionError that names its reason.
  async function answered(promise: Promise<Response | ServerFault>) {
    const value = await promise
    expect(value, value instanceof ServerFault ? value.reason : '').toBeInstanceOf(Response)
    return value as Response
  }

  it('sends { data, error: null } and { data, error: undefined } as data', async () => {
    for (const error of [null, undefined]) {
      const res = await answered(toResponse(getNote, { data: { id: 'n1' }, error }, undefined))
      expect(res.status, String(error)).toBe(200)
      expect(await res.text(), String(error)).toBe('{"id":"n1"}')
    }
  })

  it('sends { data: null, error } as the declared error', async () => {
    const res = await answered(toResponse(create, { data: null, error: { code: 'conflict', payload: { v: 7 } } }, undefined))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'conflict', payload: { v: 7 } })
  })

  it('answers { data: null, error: null } exactly as { data: null }', async () => {
    const plain = await answered(toResponse(getNote, { data: null }, undefined))
    const both = await answered(toResponse(getNote, { data: null, error: null }, undefined))
    const headers = (res: Response) => {
      const lines: string[] = []
      res.headers.forEach((value, name) => lines.push(`${name}: ${value}`))
      return lines
    }
    expect(both.status).toBe(plain.status)
    expect(headers(both)).toEqual(headers(plain))
    expect(await both.text()).toBe(await plain.text())
  })

  it('names a result with both sides set, and one with neither', async () => {
    const both = await toResponse(create, { data: { id: 'n1' }, error: { code: 'conflict' } }, undefined)
    expect(both).toBeInstanceOf(ServerFault)
    expect((both as ServerFault).reason).toBe('A handler result has both data and error')
    for (const result of [{ error: null }, {}]) {
      const neither = await toResponse(create, result, undefined)
      expect(neither, JSON.stringify(result)).toBeInstanceOf(ServerFault)
      expect((neither as ServerFault).reason).toBe('A handler must return { data } or { error }')
    }
  })
})

describe('toResponse: a handler bug is a ServerFault', () => {
  const schemas = { conflict: z.object({ v: z.number() }) }
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  const throwing = { conflict: { '~standard': { version: 1, vendor: 'x', validate: () => { throw new Error('boom') } } } }

  const cases: Array<[string, unknown, typeof schemas | undefined]> = [
    ['undefined', undefined, undefined],
    ['null', null, undefined],
    ['a number', 42, undefined],
    ['an array', [], undefined],
    ['an empty object', {}, undefined],
    ['data and error together', { data: 1, error: { code: 'conflict' } }, undefined],
    ['a non-2xx status', { data: {}, status: 404 }, undefined],
    ['a fractional status', { data: {}, status: 200.5 }, undefined],
    ['an undeclared error code', { error: { code: 'locked' } }, undefined],
    ['an inherited error code', { error: { code: 'toString' } }, undefined],
    ['an error without a code', { error: {} }, undefined],
    ['a payload failing its schema', { error: { code: 'conflict', payload: { v: 'no' } } }, schemas],
    ['an unserializable payload', { error: { code: 'conflict', payload: cycle } }, undefined],
    ['a BigInt in data', { data: { n: 1n } }, undefined],
    ['a cycle in data', { data: cycle }, undefined],
    ['undefined data under json', { data: undefined }, undefined],
    ['invalid header names', { data: {}, headers: { 'bad name': 'x' } }, undefined],
  ]
  it.each(cases)('%s', async (_name, result, errorSchemas) => {
    const out = await toResponse(create, result, errorSchemas)
    expect(out).toBeInstanceOf(ServerFault)
    expect((out as ServerFault).reason).toEqual(expect.any(String))
  })

  it('treats a throwing payload schema as a fault and keeps the cause', async () => {
    const out = await toResponse(create, { error: { code: 'conflict', payload: {} } }, throwing as never)
    expect(out).toBeInstanceOf(ServerFault)
    expect(((out as ServerFault).cause as Error).message).toBe('boom')
  })

  it('refuses data that does not fit the response type', async () => {
    expect(await toResponse(asText, { data: 5 }, undefined)).toBeInstanceOf(ServerFault)
    expect(await toResponse(asBlob, { data: 'x' }, undefined)).toBeInstanceOf(ServerFault)
    expect(await toResponse(asBuffer, { data: {} }, undefined)).toBeInstanceOf(ServerFault)
    expect(await toResponse(asForm, { data: {} }, undefined)).toBeInstanceOf(ServerFault)
  })

  it('refuses a body on a status that cannot carry one', async () => {
    expect(await toResponse(getNote, { data: {}, status: 204 }, undefined)).toBeInstanceOf(ServerFault)
    expect(await toResponse(getNote, { data: {}, status: 205 }, undefined)).toBeInstanceOf(ServerFault)
    expect(await toResponse(asText, { data: '', status: 204 }, undefined)).toBeInstanceOf(ServerFault)
  })
})

describe('INTERNAL', () => {
  it('is a 500 with exactly { code: "internal" }', async () => {
    const res = INTERNAL()
    expect(res.status).toBe(500)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(await res.text()).toBe('{"code":"internal"}')
  })
})
