import { it, expect, vi, afterAll } from 'vitest'
import { mockFetch, jsonResponse } from 'liaise/testing'

vi.useFakeTimers()
let id = 0
// Each answer holds one new notification, numbered after the `after` it was asked with.
const mock = mockFetch({
  'GET /notifications': ({ request }) => {
    const after = Number(new URL(request.url).searchParams.get('after') ?? 0)
    id = after + 1
    return jsonResponse({ items: [{ id }], latest_id: id })
  },
})
mock.install()
const shown: number[] = []
const addNotifications = (items: { id: number }[]) => shown.push(...items.map(i => i.id))

// example:poll-params:start
import { createApi, defineRequest, poll } from 'liaise'

type NotificationPage = { items: { id: number }[]; latest_id: number }

const listNotifications = defineRequest<NotificationPage, { after?: number }>()({
  method: 'GET',
  path: '/notifications',
})
const api = createApi({ baseUrl: 'https://api.example.com', requests: { listNotifications } })

// Called before each request. `last` is the latest success, undefined before the first.
const stop = poll(api.listNotifications, (last) => ({ after: last?.data.latest_id }), ({ data, error }) => {
  if (!error) addNotifications(data.items)
}, { every: 30_000 })
// example:poll-params:end

afterAll(() => { mock.restore(); vi.useRealTimers() })

it('moves `after` forward with each answer', async () => {
  await vi.advanceTimersByTimeAsync(60_000)
  stop()
  expect(shown).toEqual([1, 2, 3])
  expect(mock.calls.map(c => new URL(c.url).searchParams.get('after'))).toEqual([null, '1', '2'])
})
