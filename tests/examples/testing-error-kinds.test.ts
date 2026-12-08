import { it, expect, vi, afterEach } from 'vitest'
import { createApi, defineRequest } from 'liaise'

type User = { id: string; name: string }
// Your app's client and the code under test. A real test imports them from your own code.
const api = createApi({
  baseUrl: '/api',
  requests: { getUser: defineRequest<User>()({ method: 'GET', path: '/users/:id' }) },
})
async function userMessage(id: string): Promise<string> {
  const { data, error } = await api.getUser({ id })
  if (!error) return `Hello, ${data.name}`
  if (error.kind === 'timeout') return 'The server took too long. Try again.'
  if (error.kind === 'network') return "You're offline."
  return 'Something went wrong.'
}

afterEach(() => { vi.restoreAllMocks() })

// example:testing-error-kinds:start
import { errorResult } from 'liaise/testing'

vi.spyOn(api, 'getUser').mockResolvedValueOnce(errorResult({ kind: 'timeout' }))
const slow = await userMessage('42')     // your code, given a missed deadline

vi.spyOn(api, 'getUser').mockResolvedValueOnce(errorResult({ kind: 'network' }))
const offline = await userMessage('42')  // your code, given no connection
// example:testing-error-kinds:end

it('a stubbed timeout reaches the timeout branch', () => {
  expect(slow).toBe('The server took too long. Try again.')
})

it('a stubbed network error reaches the offline branch', () => {
  expect(offline).toBe("You're offline.")
})
