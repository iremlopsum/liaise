import { it, expect } from 'vitest'
import { createApi, defineRequest } from 'liaise'

type Orders = { orders: string[]; totalCount: number }
// Your app's client. A real test imports it from your own code.
const api = createApi({
  baseUrl: '/api',
  requests: {
    listOrders: defineRequest<Orders, { offset: number; limit: number }>()({ method: 'GET', path: '/orders' }),
  },
})

// example:testing-pager:start
import { createPager } from 'liaise'
import { mockFetch, jsonResponse } from 'liaise/testing'

const mock = mockFetch({
  'GET /api/orders': ({ request }) => {
    const offset = Number(new URL(request.url, 'http://test').searchParams.get('offset'))
    return jsonResponse({ orders: [`order ${offset + 1}`], totalCount: 50 })
  },
})

mock.install()
const pager = createPager(api.listOrders, { offset: 0, limit: 25 }, {
  toParams: (page, params) => ({ ...params, offset: (page - 1) * params.limit }),
  pageCount: result => Math.ceil(result.data.totalCount / 25),
})
await pager.load()    // each move resolves once its page is shown
await pager.goTo(2)
mock.restore()
// example:testing-pager:end

it('the pager ran against the stub and shows page 2', () => {
  expect(pager.state).toMatchObject({ page: 2, pageCount: 2, hasNext: false, data: { orders: ['order 26'] } })
})

it('sent one request per page', () => {
  expect(mock.callCount('GET /api/orders')).toBe(2)
  expect(mock.calls.map(call => call.url)).toEqual(['/api/orders?offset=0&limit=25', '/api/orders?offset=25&limit=25'])
})
