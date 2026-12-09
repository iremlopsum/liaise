// Declared errors (server track, D-2): a definition names the errors its server sends on purpose,
// `errors: { conflict: 409 }`, and a response with that status and the body
// `{ "code": "conflict", "payload": ... }` arrives as error.code and error.payload. Anything else
// stays the ordinary 'http' error it always was.
import { describe, it, expect, expectTypeOf, vi, beforeEach, afterEach } from 'vitest'
import { createApi } from '../src/create-api.js'
import { createGraphQL } from '../src/graphql.js'
import { defineRequest } from '../src/define-request.js'
import { Operation } from '../src/graphql.js'
import { ApiError } from '../src/result.js'
import { retryMiddleware } from '../src/built-in-middleware.js'

type Saved = { id: string }
const saveNote = defineRequest<Saved, { id: string; body: string }>()({
  method: 'PUT',
  path: '/notes/:id',
  errors: { conflict: 409, notFound: 404 },
})
const plain = defineRequest<Saved, { id: string; body: string }>()({ method: 'PUT', path: '/plain/:id' })
const download = defineRequest<Blob, { id: string }>()({
  method: 'GET',
  path: '/files/:id',
  responseType: 'blob',
  errors: { gone: 410 },
})
const readText = defineRequest<string, { id: string }>()({
  method: 'GET',
  path: '/texts/:id',
  responseType: 'text',
  errors: { gone: 410 },
})
const save503 = defineRequest<Saved, { id: string }>()({
  method: 'GET',
  path: '/busy/:id',
  errors: { busy: 503 },
  middleware: [retryMiddleware({ max: 1, delay: () => 0 })],
})
const shared = defineRequest<Saved, { id: string }>()({
  method: 'GET',
  path: '/shared/:id',
  errors: { conflict: 409 },
  share: true,
})

const rawBytes = defineRequest<ArrayBuffer, { id: string }>()({ method: 'GET', path: '/bytes/:id', responseType: 'arrayBuffer', errors: { gone: 410 } })
const form = defineRequest<FormData, { id: string }>()({ method: 'GET', path: '/forms/:id', responseType: 'formData', errors: { gone: 410 } })
// The same three response types without `errors`: what a failed response's body was before, and still is.
const plainBlob = defineRequest<Blob, { id: string }>()({ method: 'GET', path: '/plain-files/:id', responseType: 'blob' })
const plainBytes = defineRequest<ArrayBuffer, { id: string }>()({ method: 'GET', path: '/plain-bytes/:id', responseType: 'arrayBuffer' })
const plainForm = defineRequest<FormData, { id: string }>()({ method: 'GET', path: '/plain-forms/:id', responseType: 'formData' })

const api = createApi({
  baseUrl: 'https://api.test',
  requests: { saveNote, plain, download, readText, save503, shared, rawBytes, form, plainBlob, plainBytes, plainForm },
})

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('declared errors', () => {
  it('turns a declared code with its status into error.code and error.payload', async () => {
    const payload = { current: { id: 'n1', version: 7 } }
    fetchMock.mockResolvedValue(json(409, { code: 'conflict', payload }))
    const { error } = await api.saveNote({ id: 'n1', body: 'x' })
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ kind: 'http', status: 409, code: 'conflict', payload })
    expect(error!.body).toEqual({ code: 'conflict', payload })
  })

  it('sets code with an undefined payload when the body has none', async () => {
    fetchMock.mockResolvedValue(json(404, { code: 'notFound' }))
    const { error } = await api.saveNote({ id: 'n1', body: 'x' })
    expect(error!.code).toBe('notFound')
    expect(error!.payload).toBeUndefined()
  })

  it.each([
    ['an undeclared code', 409, { code: 'locked', payload: 1 }],
    ['a declared code with another status', 400, { code: 'conflict', payload: 1 }],
    ['a body without a code', 409, { message: 'conflict' }],
    ['a code that is not a string', 409, { code: 409, payload: 1 }],
    ['a code that names an inherited key', 409, { code: 'toString', payload: 1 }],
    ['an array body', 409, [{ code: 'conflict' }]],
  ])('leaves %s an ordinary http error', async (_label, status, body) => {
    fetchMock.mockResolvedValue(json(status, body))
    const { error } = await api.saveNote({ id: 'n1', body: 'x' })
    expect(error).toMatchObject({ kind: 'http', status, body })
    expect(error!.code).toBeUndefined()
    expect('code' in error!).toBe(false)
    expect('payload' in error!).toBe(false)
  })

  it('leaves a non-JSON body on a json endpoint null, as before', async () => {
    fetchMock.mockResolvedValue(new Response('<html>conflict</html>', { status: 409 }))
    const { error } = await api.saveNote({ id: 'n1', body: 'x' })
    expect(error).toMatchObject({ kind: 'http', status: 409, body: null })
    expect(error!.code).toBeUndefined()
  })

  it('does nothing on a definition without errors', async () => {
    fetchMock.mockResolvedValue(json(409, { code: 'conflict', payload: 1 }))
    const { error } = await api.plain({ id: 'n1', body: 'x' })
    expect(error).toMatchObject({ kind: 'http', status: 409, body: { code: 'conflict', payload: 1 } })
    expect('code' in error!).toBe(false)
  })

  it('recognizes a declared error on a blob endpoint', async () => {
    fetchMock.mockResolvedValue(json(410, { code: 'gone', payload: { at: '2026-01-01' } }))
    const { error } = await api.download({ id: 'f1' })
    expect(error).toMatchObject({ kind: 'http', status: 410, code: 'gone', payload: { at: '2026-01-01' } })
  })

  it('recognizes a declared error on an arrayBuffer and a formData endpoint, with the parsed JSON as the body', async () => {
    for (const call of [api.rawBytes, api.form]) {
      fetchMock.mockResolvedValue(json(410, { code: 'gone', payload: { at: '2026-01-01' } }))
      const { error } = await call({ id: 'x1' })
      expect(error).toMatchObject({ kind: 'http', status: 410, code: 'gone', payload: { at: '2026-01-01' } })
      expect(error!.body).toEqual({ code: 'gone', payload: { at: '2026-01-01' } })
    }
  })

  it('leaves a failed response on an endpoint without errors as it was: a Blob, an ArrayBuffer, and null for formData', async () => {
    fetchMock.mockImplementation(async () => json(410, { code: 'gone' }))
    const blob = await api.plainBlob({ id: 'x1' })
    expect(blob.error!.body).toBeInstanceOf(Blob)
    const bytes = await api.plainBytes({ id: 'x1' })
    expect(bytes.error!.body).toBeInstanceOf(ArrayBuffer)
    // A JSON error body can't be read as form data, so there is no body to give.
    const formData = await api.plainForm({ id: 'x1' })
    expect(formData.error!.body).toBeNull()
    for (const { error } of [blob, bytes, formData]) {
      expect(error).toMatchObject({ kind: 'http', status: 410 })
      expect(error!.code).toBeUndefined()
    }
  })

  it('keeps a non-JSON error body as its text on a blob or text endpoint that declares errors', async () => {
    fetchMock.mockResolvedValue(new Response('gone for good', { status: 410 }))
    const blob = await api.download({ id: 'f1' })
    expect(blob.error).toMatchObject({ kind: 'http', status: 410, body: 'gone for good' })
    expect(blob.error!.code).toBeUndefined()

    fetchMock.mockResolvedValue(new Response('gone for good', { status: 410 }))
    const text = await api.readText({ id: 't1' })
    expect(text.error).toMatchObject({ kind: 'http', status: 410, body: 'gone for good' })
  })

  it('reads a declared error on a text endpoint, and keeps the body as text', async () => {
    fetchMock.mockResolvedValue(json(410, { code: 'gone', payload: null }))
    const { error } = await api.readText({ id: 't1' })
    expect(error).toMatchObject({ code: 'gone', payload: null, body: '{"code":"gone","payload":null}' })
  })

  it('leaves an undeclared error body on a text endpoint the text it was', async () => {
    fetchMock.mockResolvedValue(json(404, { message: 'no such text' }))
    const a = await api.readText({ id: 't1' })
    expect(a.error).toMatchObject({ kind: 'http', status: 404, body: '{"message":"no such text"}' })
    fetchMock.mockResolvedValue(new Response('404', { status: 404 }))
    const b = await api.readText({ id: 't1' })
    expect(b.error!.body).toBe('404')
  })

  it('lets retryMiddleware retry a declared 5xx like any 5xx', async () => {
    fetchMock
      .mockResolvedValueOnce(json(503, { code: 'busy' }))
      .mockResolvedValueOnce(json(503, { code: 'busy', payload: 2 }))
    const { error } = await api.save503({ id: 'n1' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(error).toMatchObject({ status: 503, code: 'busy', payload: 2 })
  })

  it('gives every caller of a shared request the code and its own payload', async () => {
    let respond!: (r: Response) => void
    fetchMock.mockReturnValue(new Promise<Response>(r => { respond = r }))
    const a = api.shared({ id: 's1' })
    const b = api.shared({ id: 's1' })
    await new Promise(r => setTimeout(r, 0))
    respond(json(409, { code: 'conflict', payload: { n: 1 } }))
    const [ra, rb] = await Promise.all([a, b])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(ra.error).toMatchObject({ code: 'conflict', payload: { n: 1 } })
    expect(rb.error).toMatchObject({ code: 'conflict', payload: { n: 1 } })
    expect(ra.error!.payload).not.toBe(rb.error!.payload)
  })

  it('types code and payload as optional on every ApiError', () => {
    expectTypeOf<ApiError['code']>().toEqualTypeOf<string | undefined>()
    expectTypeOf<ApiError['payload']>().toEqualTypeOf<unknown>()
  })
})

describe('declared errors and GraphQL', () => {
  it("doesn't take errors on an operation", () => {
    // @ts-expect-error — declared errors are REST only (spec D-4)
    new Operation<{ id: string }, Saved>({ operation: 'query Q { a }', errors: { conflict: 409 } })
  })

  it('leaves a GraphQL error alone, whatever its body says', async () => {
    const gql = createGraphQL({
      endpoint: 'https://api.test/graphql',
      operations: { saveNote: new Operation<{ id: string }, Saved>({ operation: 'mutation SaveNote($id: ID!) { saveNote(id: $id) { id } }' }) },
    })
    fetchMock.mockResolvedValue(json(409, { code: 'conflict', payload: 1 }))
    const { error } = await gql.saveNote({ id: 'n1' })
    expect(error).toMatchObject({ kind: 'http', status: 409 })
    expect('code' in error!).toBe(false)
  })
})
