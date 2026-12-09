import { describe, it, expect } from 'vitest'

// example:serving-contract-test:start
import { z } from 'zod'
import { createApi, defineRequest } from 'liaise'
import { implement, mount } from 'liaise/server'
import { fetchFrom } from 'liaise/testing'

type Note = { id: string; body: string }

const saveNote = defineRequest<Note, { id: string; body: string }>()({
  method: 'PUT',
  path: '/notes/:id',
  errors: { conflict: 409 },
})

const routes = [
  implement(saveNote, { input: z.object({ id: z.string(), body: z.string() }) }, input =>
    input.body === 'stale'
      ? { error: { code: 'conflict' as const, payload: { id: input.id, body: 'newer' } } }
      : { data: input },
  ),
]

// The client calls the mounted handler in-process: no port, no mock to keep in step.
const api = createApi({
  baseUrl: 'https://api.test',
  requests: { saveNote },
  fetch: fetchFrom(mount(routes)),
})

const saved = await api.saveNote({ id: 'n1', body: 'hello' })
const stale = await api.saveNote({ id: 'n1', body: 'stale' })
// example:serving-contract-test:end

describe('serving contract test example', () => {
  it('saves a note and hands back the declared conflict', () => {
    expect(saved.data).toEqual({ id: 'n1', body: 'hello' })
    expect(stale.error).toMatchObject({ kind: 'http', status: 409, code: 'conflict', payload: { id: 'n1', body: 'newer' } })
  })
})
