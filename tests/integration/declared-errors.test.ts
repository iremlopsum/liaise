// Declared errors over real HTTP: a node:http server sends { code, payload } with the declared
// status, and the client's real fetch reads it, on a JSON endpoint and on a blob endpoint.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createApi } from '../../src/create-api.js'
import { defineRequest } from '../../src/define-request.js'
import { startServer, type TestServer } from './server.js'

let server: TestServer
beforeAll(async () => { server = await startServer() })
afterAll(async () => { await server.close() })

const api = () => createApi({
  baseUrl: server.baseUrl,
  requests: {
    save: defineRequest<{ id: string }, { status: string; code: string }>()({
      method: 'PUT',
      path: '/declared/:status/:code',
      errors: { conflict: 409 },
    }),
    download: defineRequest<Blob, { status: string; code: string }>()({
      method: 'GET',
      path: '/declared/:status/:code',
      responseType: 'blob',
      errors: { gone: 410 },
    }),
  },
})

describe('declared errors over HTTP', () => {
  it('reads a declared error on a JSON endpoint', async () => {
    const { error } = await api().save({ status: '409', code: 'conflict' })
    expect(error).toMatchObject({ kind: 'http', status: 409, code: 'conflict', payload: { method: 'PUT' } })
  })

  it('reads a declared error on a blob endpoint', async () => {
    const { error } = await api().download({ status: '410', code: 'gone' })
    expect(error).toMatchObject({ kind: 'http', status: 410, code: 'gone', payload: { method: 'GET' } })
  })

  it('leaves an undeclared code an ordinary http error with its body', async () => {
    const { error } = await api().save({ status: '409', code: 'locked' })
    expect(error).toMatchObject({ kind: 'http', status: 409, body: { code: 'locked', payload: { method: 'PUT' } } })
    expect('code' in error!).toBe(false)
  })
})
