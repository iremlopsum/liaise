import { describe, it, expect, expectTypeOf, afterAll } from 'vitest'
import { mockFetch, jsonResponse } from 'liaise/testing'

const mock = mockFetch({ 'GET /folders/:folder/notes': jsonResponse([{ id: 'n1', title: 'Groceries' }]) })
mock.install()

// example:params-of:start
import { createApi, defineRequest, type ParamsOf } from 'liaise'
import { z } from 'zod/v4'

// The server's schema for what comes in. Query values arrive as strings, so numbers coerce.
const listNotesInput = z.object({
  folder: z.string(),
  since: z.coerce.number(),
  limit: z.coerce.number().default(20),
})

// The definition both ends import. The client's params come from the schema's type.
type Note = { id: string; title: string }
const listNotes = defineRequest<Note[], ParamsOf<typeof listNotesInput>>()({
  method: 'GET',
  path: '/folders/:folder/notes',
})

const api = createApi({ baseUrl: 'https://api.example.com', requests: { listNotes } })
const { data } = await api.listNotes({ folder: 'inbox', since: 1700000000 })
//                                  ^? { folder: string; since: number; limit?: number }
// example:params-of:end

afterAll(() => mock.restore())

describe('ParamsOf on a real endpoint', () => {
  it('types the call from the schema', () => {
    expectTypeOf(api.listNotes).parameter(0).toEqualTypeOf<{ folder: string; since: number; limit?: number | undefined }>()
    expect(data).toEqual([{ id: 'n1', title: 'Groceries' }])
  })

  it('sends what the schema accepts on the other end', () => {
    const url = new URL(String(mock.calls[0].url))
    expect(url.pathname).toBe('/folders/inbox/notes')
    const received = { folder: 'inbox', ...Object.fromEntries(url.searchParams) }
    expect(received).toEqual({ folder: 'inbox', since: '1700000000' })
    expect(listNotesInput.parse(received)).toEqual({ folder: 'inbox', since: 1700000000, limit: 20 })
  })
})
