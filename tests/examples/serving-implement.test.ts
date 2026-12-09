import { describe, it, expect } from 'vitest'

// example:serving-implement:start
import { z } from 'zod'
import { defineRequest } from 'liaise'
import { implement, mount } from 'liaise/server'

type Note = { id: string; body: string }

// The definition both ends import. `unknownNote` is the one failure a client can see by name.
const getNote = defineRequest<Note, { id: string }>()({
  method: 'GET',
  path: '/notes/:id',
  errors: { unknownNote: 404 },
})

const notes = new Map([['n1', { id: 'n1', body: 'hello' }]])

// The server's half: a schema for what comes in, and the handler that answers it.
const getNoteRoute = implement(getNote, { input: z.object({ id: z.string() }) }, ({ id }) => {
  const note = notes.get(id)
  return note ? { data: note } : { error: { code: 'unknownNote' as const } }
})

// A function from a web Request to a Response, for any host that serves one.
const handler = mount([getNoteRoute], { onError: (error, { route }) => console.error(route.path, error) })

const found = await handler(new Request('https://api.test/notes/n1'))
const missing = await handler(new Request('https://api.test/notes/n9'))
// example:serving-implement:end

describe('serving implement example', () => {
  it('answers a known note and a declared error', async () => {
    expect(found.status).toBe(200)
    expect(await found.json()).toEqual({ id: 'n1', body: 'hello' })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ code: 'unknownNote' })
  })
})
