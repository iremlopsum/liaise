import http from 'node:http'

export interface TestServer {
  baseUrl: string
  callCounts: Map<string, number>
  // Like callCounts, but keyed by "METHOD /pathname?search" (the query string as
  // sent), for counting the requests of one page of a paginated route.
  queryCounts: Map<string, number>
  close: () => Promise<void>
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString() })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

function readRaw(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const payload = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': String(Buffer.byteLength(payload)),
  })
  res.end(payload)
}

export function startServer(): Promise<TestServer> {
  const callCounts = new Map<string, number>()
  const queryCounts = new Map<string, number>()

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url!, `http://127.0.0.1`)
      const method = req.method!
      const pathname = url.pathname
      const countKey = `${method} ${pathname}`
      callCounts.set(countKey, (callCounts.get(countKey) ?? 0) + 1)
      const queryKey = `${countKey}${url.search}`
      queryCounts.set(queryKey, (queryCounts.get(queryKey) ?? 0) + 1)

      try {
        if (method === 'GET' && pathname === '/hello') {
          sendJson(res, 200, { message: 'hello' })

        } else if (method === 'GET' && pathname.startsWith('/users/')) {
          const id = pathname.split('/')[2]
          if (!id) {
            res.writeHead(404)
            res.end()
          } else {
            sendJson(res, 200, { id, name: `User ${id}` })
          }

        } else if (method === 'GET' && pathname === '/pages') {
          // Three pages of two items. `cursor` is the page index; its absence
          // means page 0, and the last page reports `cursor: null`.
          const cursor = Number(url.searchParams.get('cursor') ?? '0')
          const last = 2
          sendJson(res, 200, {
            items: [cursor * 2, cursor * 2 + 1],
            cursor: cursor < last ? String(cursor + 1) : null,
          })

        } else if (method === 'GET' && pathname === '/numbered') {
          // 230 numbered items, served by `offset` and `limit` (default 10),
          // after `delay` ms (default 0) so a test can make an earlier request
          // reply after a later one. Reports `totalCount: 230`.
          const offset = Number(url.searchParams.get('offset') ?? '0')
          const limit = Number(url.searchParams.get('limit') ?? '10')
          const delay = Number(url.searchParams.get('delay') ?? '0')
          if (delay > 0) await new Promise(r => setTimeout(r, delay))
          const total = 230
          const items: number[] = []
          for (let i = offset; i < Math.min(offset + limit, total); i++) items.push(i)
          sendJson(res, 200, { items, totalCount: total })

        } else if (method === 'GET' && pathname === '/search') {
          const params: Record<string, string> = {}
          url.searchParams.forEach((v, k) => { params[k] = v })
          sendJson(res, 200, { params })

        } else if (method === 'POST' && pathname === '/echo') {
          const raw = await readBody(req)
          let body: unknown = null
          if (raw) {
            try {
              body = JSON.parse(raw) as unknown
            } catch {
              sendJson(res, 400, { error: 'Invalid JSON' })
              return
            }
          }
          sendJson(res, 200, { body, contentType: req.headers['content-type'] ?? null })

        } else if (method === 'POST' && pathname === '/echo-bytes') {
          const raw = await readRaw(req)
          sendJson(res, 200, { bytes: [...raw], contentType: req.headers['content-type'] ?? null })

        } else if (method === 'GET' && pathname === '/whoami') {
          // Waits so concurrent calls overlap, then reports who the request
          // says it is — what lets a share test prove each user got their own
          // answer, not just that the call count was right.
          await new Promise(r => setTimeout(r, 30))
          sendJson(res, 200, { authorization: req.headers.authorization ?? null })

        } else if (method === 'GET' && pathname === '/headers') {
          sendJson(res, 200, { headers: req.headers })

        } else if (method === 'DELETE' && pathname === '/no-content') {
          res.writeHead(204)
          res.end()

        } else if (method === 'GET' && pathname === '/redirect') {
          res.writeHead(302, { Location: '/hello' })
          res.end()
        } else if (pathname.startsWith('/declared/')) {
          // /declared/<status>/<code>: a declared error in the wire format, { code, payload }.
          const [, , status, code] = pathname.split('/')
          sendJson(res, Number(status), { code, payload: { method } })
        } else if (pathname.startsWith('/status/')) {
          const code = parseInt(pathname.split('/')[2], 10)
          res.writeHead(isNaN(code) ? 400 : code)
          res.end()

        } else if (method === 'GET' && pathname === '/slow-body') {
          // Sends real headers (a genuine 200), then a partial, unparsable
          // chunk of body, then pauses well past any test's abort window
          // before finishing. This is what lets a test abort mid-body-read —
          // after the Response exists, before the network read in
          // `sendExchange` (src/utils/exchange.ts, response.text()) has
          // anything more to consume — the exact window where an abort must
          // not be misreported as a parse failure on a server that answered
          // fine.
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.write('{"partial":true,')
          setTimeout(() => { if (!res.writableEnded) res.end('"done":true}') }, 2000)

        } else if (method === 'GET' && pathname === '/slow-body-error') {
          // Same shape as /slow-body, but a genuine error status (a gateway
          // returning a slow multi-chunk 502/503 page is the realistic
          // case) — this is what lets a test abort while an ERROR body is
          // still downloading: `sendExchange` reads a non-2xx body with the
          // same code, and the same abort check, as a success body.
          res.writeHead(503, { 'Content-Type': 'application/json' })
          res.write('{"partial":true,')
          setTimeout(() => { if (!res.writableEnded) res.end('"done":true}') }, 2000)

        } else if (method === 'GET' && pathname === '/flaky') {
          const FLAKY_FAIL_COUNT = 2 // fail this many times, then succeed
          // `count` is read AFTER the shared increment at the top of the handler,
          // so it reflects the current call number (1-based):
          //   call 1 → count=1, 1<=2 → 503
          //   call 2 → count=2, 2<=2 → 503
          //   call 3 → count=3, 3<=2 is false → 200 { recovered: true }
          const count = callCounts.get('GET /flaky') ?? 0
          if (count <= FLAKY_FAIL_COUNT) {
            res.writeHead(503)
            res.end()
          } else {
            sendJson(res, 200, { recovered: true })
          }

        } else if (method === 'POST' && pathname === '/graphql') {
          const raw = await readBody(req)
          const { query, variables = {} } = JSON.parse(raw) as {
            query: string
            variables?: Record<string, unknown>
          }
          if (query.includes('gqlHello')) {
            sendJson(res, 200, { data: { hello: 'world' } })
          } else if (query.includes('gqlUser')) {
            sendJson(res, 200, { data: { user: { id: variables.id, name: `User ${variables.id}` } } })
          } else if (query.includes('gqlSlow')) {
            // Delayed so concurrent identical operations overlap in flight.
            await new Promise(r => setTimeout(r, 30))
            sendJson(res, 200, { data: { slow: { id: variables.id ?? null } } })
          } else if (query.includes('gqlNumbered')) {
            // The /numbered route over GraphQL: `offset` and `limit` variables.
            const offset = Number(variables.offset ?? 0)
            const limit = Number(variables.limit ?? 10)
            const items: number[] = []
            for (let i = offset; i < Math.min(offset + limit, 230); i++) items.push(i)
            sendJson(res, 200, { data: { numbered: { items, totalCount: 230 } } })
          } else if (query.includes('gqlError')) {
            sendJson(res, 200, { errors: [{ message: 'Something went wrong' }] })
          } else if (query.includes('gqlMutation')) {
            sendJson(res, 200, { data: { createUser: { id: '99', name: variables.name ?? 'New' } } })
          } else if (query.includes('gqlNoData')) {
            // A 200 carrying neither data nor errors — a protocol violation
            // the GraphQL client must report rather than pass off as a
            // success with data: null.
            sendJson(res, 200, {})
          } else {
            res.writeHead(400)
            res.end()
          }

        } else {
          res.writeHead(404)
          res.end()
        }
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500)
          res.end()
        }
      }
    })()
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      const addr = server.address() as { address: string; port: number }
      resolve({
        baseUrl: `http://${addr.address}:${addr.port}`,
        callCounts,
        queryCounts,
        close: () => new Promise<void>((r, rj) => {
          server.closeAllConnections()
          server.close((err) => (err ? rj(err) : r()))
        }),
      })
    })
  })
}
