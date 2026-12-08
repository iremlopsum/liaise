import { it, expect } from 'vitest'
import { mockFetch, jsonResponse } from 'liaise/testing'

// The server answers the first move slowly, so without the queue the second would land first.
const landed: string[] = []
const mock = mockFetch({
  'POST /projects/:project_id/move': async ({ request }) => {
    const { card_id } = (await request.json()) as { card_id: string }
    await new Promise(r => setTimeout(r, card_id === 'a' ? 20 : 0))
    landed.push(card_id)
    return jsonResponse({ id: card_id })
  },
})
mock.install()

// example:queue:start
import { createApi, defineRequest } from 'liaise'
import { queueMiddleware } from 'liaise/middleware'

type Card = { id: string }
type Move = { card_id: string; before_id?: string; after_id?: string }

// Every move on the board waits for the one before it, whichever endpoint it uses.
const boardQueue = queueMiddleware({ key: () => 'board' })

const moveCard = defineRequest<Card, Move>()({
  method: 'POST',
  path: '/projects/:project_id/move',
  middleware: [boardQueue],
})

const api = createApi({ baseUrl: 'https://api.example.com', requests: { moveCard } })

const first = api.moveCard({ project_id: 'p1', card_id: 'a', after_id: 'x' })
const second = api.moveCard({ project_id: 'p1', card_id: 'b', after_id: 'a' }) // sent once the first has settled
// example:queue:end

it('sends the second move only after the first has settled', async () => {
  await Promise.all([first, second])
  mock.restore()
  expect(landed).toEqual(['a', 'b'])
})
