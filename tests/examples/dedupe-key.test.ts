import { it, expect } from 'vitest'
import { mockFetch, jsonResponse } from 'liaise/testing'

const mock = mockFetch({
  'GET /board/columns/:column_key/cards': async () => {
    await new Promise(r => setTimeout(r, 10))
    return jsonResponse({ cards: [], next: null })
  },
})
mock.install()

// example:dedupe-key:start
import { createApi, defineRequest } from 'liaise'

type CardPage = { cards: { id: string }[]; next: string | null }

const listColumnCards = defineRequest<CardPage, { cursor?: string }>()({
  method: 'GET',
  path: '/board/columns/:column_key/cards',
  // The same column cancels its older load. Other columns keep theirs.
  dedupe: (params) => params.column_key,
})

const api = createApi({ baseUrl: 'https://api.example.com', requests: { listColumnCards } })

const todo = api.listColumnCards({ column_key: 'todo' })                    // ends with kind 'abort'
const done = api.listColumnCards({ column_key: 'done' })                    // completes
const todoAgain = api.listColumnCards({ column_key: 'todo', cursor: 'c2' }) // completes
// example:dedupe-key:end

it('cancels only the older load of the same column', async () => {
  const [a, b, c] = await Promise.all([todo, done, todoAgain])
  mock.restore()
  expect(a.error?.kind).toBe('abort')
  expect(b.error).toBeNull()
  expect(c.error).toBeNull()
})
