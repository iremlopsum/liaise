import { describe, it, expect, afterAll } from 'vitest'
import { mockFetch, jsonResponse } from 'liaise/testing'

const latest = { id: 'n1', body: 'Milk, eggs, bread', version: 7 }
const mock = mockFetch({ 'PUT /notes/:id': jsonResponse({ code: 'conflict', payload: latest }, { status: 409 }) })
mock.install()
const merged: unknown[] = []
const showMergeDialog = (note: unknown) => { merged.push(note) }

// example:declared-errors:start
import { createApi, defineRequest } from 'liaise'

type Note = { id: string; body: string; version: number }

const saveNote = defineRequest<Note, Note>()({
  method: 'PUT',
  path: '/notes/:id',
  errors: { conflict: 409 },
})

const api = createApi({ baseUrl: 'https://api.example.com', requests: { saveNote } })

const { error } = await api.saveNote({ id: 'n1', body: 'Milk, eggs', version: 6 })
if (error?.code === 'conflict') {
  // The server answered 409 with { "code": "conflict", "payload": <the note it has> }
  showMergeDialog(error.payload as Note)
}
// example:declared-errors:end

afterAll(() => mock.restore())

describe('declared errors example', () => {
  it('hands the conflict payload to the app', () => {
    expect(error).toMatchObject({ kind: 'http', status: 409, code: 'conflict' })
    expect(merged).toEqual([latest])
  })
})
