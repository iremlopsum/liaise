import { describe, it, expect } from 'vitest'

// example:serving-core-result:start
import { z } from 'zod'
import { defineRequest } from 'liaise'
import { implement, mount } from 'liaise/server'

type Note = { id: string; body: string }

// Your core's result: the shape liaise's client returns, with the other side null.
type Result<T, C extends string> = { data: T; error: null } | { data: null; error: { code: C } }

const notes = new Map([['n1', { id: 'n1', body: 'hello' }]])

function readNote(id: string): Result<Note, 'unknownNote'> {
  const note = notes.get(id)
  return note ? { data: note, error: null } : { data: null, error: { code: 'unknownNote' } }
}

const getNote = defineRequest<Note, { id: string }>()({
  method: 'GET',
  path: '/notes/:id',
  errors: { unknownNote: 404 },
})

// The handler returns the core's result as it is, with no adapter in between.
const handler = mount([implement(getNote, { input: z.object({ id: z.string() }) }, ({ id }) => readNote(id))])

const found = await handler(new Request('https://api.test/notes/n1'))
const missing = await handler(new Request('https://api.test/notes/n9'))
// example:serving-core-result:end

describe('serving core result example', () => {
  it("answers the core's data and its declared error", async () => {
    expect(found.status).toBe(200)
    expect(await found.json()).toEqual({ id: 'n1', body: 'hello' })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ code: 'unknownNote' })
  })
})
