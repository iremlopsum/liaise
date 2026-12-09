# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [5.6.0] — 2026-12-09

Adds `liaise/server`, which serves an API from the definitions its client already calls. On the client side it adds `ParamsOf`, which types a client's params from the schema the server checks them with, and declared errors, which arrive as `error.code` and `error.payload`. Existing code needs no changes; see [MIGRATION.md](./MIGRATION.md#upgrading-to-560).

### Added

- **`liaise/server`, a fourth entry point.** `implement(definition, { input?, errors? }, handler)` binds a definition to Standard Schema validators and a handler. `mount(routes, { basePath?, onError? })` turns the routes into one fetch handler, `(request: Request) => Promise<Response>`, for any host that serves one. It uses only web-standard APIs, and nothing the core imports reaches it, so a client bundle never contains it ([Serving your API](https://iremlopsum.github.io/liaise/guide/serving-your-api/), [liaise/server](https://iremlopsum.github.io/liaise/reference/liaise-server/)).
- **The compiler checks the server against the definition.** The `input` schema has to match the definition's params as `ParamsOf` reads it: a named field the client can send and the schema lacks is a type error, optional fields included. The handler's `data` has to be the response type, and its `error.code` one of the declared error names ([What implement checks](https://iremlopsum.github.io/liaise/guide/serving-your-api/#what-implement-checks)).
- **A handler returns `{ data, status?, headers? }` or `{ error: { code, payload? }, headers? }`.** The other side may be `null`, so a core that returns the shape liaise's client gives, `{ data, error: null }` or `{ data: null, error }`, can be returned as it is ([What a handler returns](https://iremlopsum.github.io/liaise/guide/serving-your-api/#what-a-handler-returns)).
- **What `mount` answers.** The handler's 2xx status (200 by default, 204 for `responseType: 'none'`); a declared error's status with the body `{ "code", "payload" }`; `400` `invalid` with the issues in `payload.issues`, for input the schema refuses or a body that isn't a JSON object; `404` `noRoute` when no route matches; `405` `methodNotAllowed` with an `Allow` header; `415` `unsupported` for a body whose `Content-Type` is missing or isn't JSON; and `500` `internal`, with nothing about the failure in the body. The handler `mount` returns never rejects. `mount` throws a `TypeError` only while it is set up, for five configuration mistakes ([Every answer mount produces](https://iremlopsum.github.io/liaise/reference/liaise-server/#every-answer-mount-produces)).
- **`onError(error, { request, route })`** is called once for each failure in your handlers or schemas that answers `500`: a handler that throws or returns what it may not, a payload its schema refuses, or an input schema that throws. It gets what the handler threw or the input schema's error, or, for a failure liaise finds in what the handler returned, an `Error` named `ServerFault` whose message says what was wrong. Without `onError` nothing is logged ([When the server fails](https://iremlopsum.github.io/liaise/guide/serving-your-api/#when-the-server-fails)).
- **Route matching.** A route's template is its definition's path. When two routes match, more literal segments win (`/notes/new` over `/notes/:id`), then more fixed query pairs (`/items/bulk?dryRun=true` over `/items/bulk`), then the first registered ([How routes match](https://iremlopsum.github.io/liaise/reference/liaise-server/#how-routes-match)).
- **`fetchFrom(handler)`** in `liaise/testing` makes a fetch handler a client's `fetch`, so a contract test runs both ends with no port ([Test the client against the server](https://iremlopsum.github.io/liaise/reference/liaisetesting/#test-the-client-against-the-server)).
- **`ParamsOf<S>`**, a type, reads a client's params from the schema the server checks them with. Each field takes the schema's input type, or its output type where the input is `unknown`, as with `z.coerce.number()`. A field with a default stays optional. Only top-level fields are mapped ([A contract for both ends](https://iremlopsum.github.io/liaise/guide/a-contract-for-both-ends/)).
- **Declared errors.** A REST definition can say `errors: { conflict: 409 }`. A response with that status and the JSON body `{ "code": "conflict", "payload": … }` then has `error.code` and `error.payload`. Any other response stays an ordinary `'http'` error with its body. GraphQL operations don't take `errors`. `errorResult({ kind: 'http', status: 409, code: 'conflict', payload })` in `liaise/testing` builds one for a test ([Errors the server sends on purpose](https://iremlopsum.github.io/liaise/guide/handling-errors/#errors-the-server-sends-on-purpose)).
- **New exports:** the type `ParamsOf` from `liaise`; `implement`, `mount` and the types `Route`, `HandlerContext`, `HandlerResult` and `MountOptions` from `liaise/server`; `fetchFrom` from `liaise/testing`.

### Changed

- **An endpoint that declares `errors` reads a failed response's body as text,** which is how the code is found. On a `blob`, `arrayBuffer` or `formData` endpoint that declares them, `error.body` for a non-2xx response is the parsed JSON, or the text. Without `errors` it is a `Blob` on a `blob` endpoint, an `ArrayBuffer` on an `arrayBuffer` endpoint, and `null` on a `formData` endpoint unless the error body is itself form data. That is unchanged.
- **Types.** `Request` takes a third, optional type parameter: the declared error names. `defineRequest` infers it from `errors`, and it is `never` without them. A definition with errors still assigns to `Request<P, R>`, so `createApi`, `poll`, `createPager`, `paginate` and `withHeaders` take it as before. `ApiError` has two new optional fields, `code` and `payload`.

### Documentation

- New guide pages, [A contract for both ends](https://iremlopsum.github.io/liaise/guide/a-contract-for-both-ends/) and [Serving your API](https://iremlopsum.github.io/liaise/guide/serving-your-api/), and a reference page, [liaise/server](https://iremlopsum.github.io/liaise/reference/liaise-server/). The serving guide covers running the handler on a host, moving an existing router's routes over one at a time, and query lists and flags. The playground has a "Both ends" example that runs a mounted handler in the browser.

`liaise/server` leaves server middleware and routing beyond method and path to the host, and reads only JSON request bodies for now: a body of another type is a `415`. liaise's tests run it over real HTTP on a Node server and on Hono 4 through `@hono/node-server`, in both of Hono's ways to mount a handler. Hono 5, Bun, Deno and Workers take the same kind of handler but are not run.

Sizes, gzipped: `liaise/server` is 3.1 kB by itself, and 17.3 kB with the core entry. A REST-only import is 7.3 kB (was 7.1 kB), 9.9 kB with `poll` and `pollUntil` (was 9.7 kB), and 10.2 kB with `createPager` (was 10.0 kB). A GraphQL-only import is 5.5 kB (was 5.4 kB). The core entry is 14.7 kB (was 14.5 kB), and 16.6 kB with all the middleware (was 16.3 kB). The growth in the client is declared errors.

## [5.5.0] — 2026-12-08

The GraphQL client now knows a query from a mutation, and retries and caches leave mutations alone. Also adds `queueMiddleware`, `dedupe` by key, `poll` params that change, and `errorResult` for every error kind. A call that skips a cache now refreshes it, and cached data is frozen; see [MIGRATION.md](./MIGRATION.md#upgrading-to-550).

### Added

- **Query or mutation, decided once per GraphQL operation.** A split client goes by the record (`queries` or `mutations`), and a flat client by the first operation in each document (after any fragments), read when the client is built. A document liaise can't read, such as a `subscription`, counts as a mutation, the side that is never retried or cached by default. Middleware reads it as `ctx.operationType` ([Query or mutation](https://iremlopsum.github.io/liaise/reference/middlewarecontext/#query-or-mutation)).
- **`error.request.name` and `error.request.operationType`.** `name` is the key you gave the endpoint or operation, on both clients, and `''` on an error built outside a call. `operationType` is on GraphQL errors. Neither holds variables, so both are safe to send to an error tracker ([Which call failed](https://iremlopsum.github.io/liaise/guide/handling-errors/#which-call-failed)).
- **`createGraphQL({ timeout: { queries, mutations } })`** sets a default deadline per operation type. A side left out has none, so `{ queries: 45_000 }` gives mutations no deadline unless they set their own ([Queries only](https://iremlopsum.github.io/liaise/guide/cancelling-deadlines-and-stale-requests/#queries-only)).
- **`retryMiddleware({ methods })`** retries only the methods listed, compared without regard to case. A call with any other method is sent once, and `retryOn` isn't asked about it (#32, [Retry only what is safe to send twice](https://iremlopsum.github.io/liaise/guide/retries-caching-and-logging/#retry-only-what-is-safe-to-send-twice)).
- **`queueMiddleware({ key })`** in `liaise/middleware` sends calls with the same key one at a time, in the order they reach it. The default is one line per endpoint, and on GraphQL one per operation type as well. A failure doesn't hold up the line. The wait counts against the call's `timeout`, a call canceled or timed out while it waits ends as `'abort'` or `'timeout'` without being sent, and `result.retry()` joins the back (#30, [Send writes in order](https://iremlopsum.github.io/liaise/guide/retries-caching-and-logging/#send-writes-in-order)).
- **`dedupe` takes a key function:** `(params) => key` on an endpoint, `(variables) => key` on an operation. A call then cancels only the in-flight call with the same key. Keys are compared as strings and computed from the caller's params before any middleware runs. A key function that throws fails the call with `kind: 'network'`, and nothing is sent (#29, [Dedupe by key](https://iremlopsum.github.io/liaise/guide/cancelling-deadlines-and-stale-requests/#dedupe-by-key)).
- **`poll` and `pollUntil` take `params` as a function** of the latest successful `Result` (`undefined` before the first), called before each request, so each request can ask from where the last answer left off. A caller that passes a function polls alone. If the function throws or returns something that isn't an object, that request fails with `kind: 'middleware'` and nothing is sent: `poll` backs off, and `pollUntil` ends (#31, [Params that change](https://iremlopsum.github.io/liaise/guide/polling/#params-that-change)).
- **`errorResult({ kind, ... })`** in `liaise/testing` builds any error kind (`'http'`, `'parse'`, `'network'`, `'timeout'`, `'abort'`, `'middleware'`) in the shape the client returns for it, with `status`, `statusText`, `body`, `headers`, `request` and `partialData` where the kind has them ([errorResult for each kind](https://iremlopsum.github.io/liaise/reference/liaisetesting/#errorresult-for-each-kind)).
- **New exports:** the types `GraphQLTimeouts`, `OperationType` and `PollParams` from `liaise`; `queueMiddleware` and the type `QueueOptions` from `liaise/middleware`; the types `ErrorResultOptions` and `ErrorResultRequest` from `liaise/testing`.

### Changed

- **`retryMiddleware` no longer retries GraphQL mutations.** It retries queries and sends a mutation once, without asking `retryOn`. `mutations: true` brings back the old behavior, on the client's retry or on one operation's ([GraphQL mutations are never retried](https://iremlopsum.github.io/liaise/guide/retries-caching-and-logging/#graphql-mutations-are-never-retried)).
- **`cacheMiddleware` never caches a GraphQL mutation,** even with `methods: ['POST']`, unless you also pass `mutations: true`.
- **`skipMiddleware: [cache]` refreshes the entry.** The call goes to the network, and a successful answer replaces the cached one. Before, nothing was stored. A failed refresh keeps the old entry, and `debug` logs the refresh as `REFRESH` ([Cache repeated reads](https://iremlopsum.github.io/liaise/guide/retries-caching-and-logging/#cache-repeated-reads)).
- **Cached data is frozen.** The `data` of a cached result is deep-frozen (plain objects and arrays only), and every hit returns that one object, so editing it throws a `TypeError` in strict-mode code (every ES module). A middleware outside the cache that edits `data` in place now fails the call with `kind: 'middleware'`. A call that skips the cache gets frozen data too, since its answer is stored.
- **`ApiError.request` has a `name` field,** and on GraphQL an `operationType` field. A test that compares `error.request` with `toEqual({ method, url, params })` needs them added, and TypeScript code that builds an object typed `ApiError['request']` needs `name`.
- **Types.** `RequestConfig` and `OperationConfig` take an optional type parameter (`TParams` and `TVariables`, default `any`) that types the key function's argument. `poll` and `pollUntil` are overloaded, and in the plain form a params object with a field named `bind` no longer compiles: that constraint is what stops TypeScript before 5.1 from taking a params function as plain params.

### Fixed

- **A split client's query and mutation with the same name shared a cache entry.** The cache key now includes the operation type.
- **An older identical read that finished after a refresh replaced the refreshed entry.** It no longer does.
- **A reply in flight when `clear()` was called was stored.** It is dropped now, so a request sent before logout can't refill the cache.
- **Replacing an entry in a full cache evicted another entry.**
- **`errorResult(204)`, `205` and `304` threw a `TypeError`,** because a `Response` with those statuses can't have a body. They now build a `Response` without one and keep the body you passed in `error.body`. `errorResult(0)` builds a `'network'` error instead of throwing a `RangeError`.

### Documentation

- Pagination states what the pager already did, each point now pinned by a test: a move updates `state` before it returns, `target === page` while a refresh loads, an abort with a move in flight notifies once more (unsubscribe first to stop silently), the pager has no cache `clear()` (make a new pager), and an endpoint's `cacheMiddleware` answers `refresh()` unless the pager's options skip it. The testing guide has a section on testing a pager ([Stopping a pager](https://iremlopsum.github.io/liaise/guide/pagination/#stopping-a-pager), [Testing a pager](https://iremlopsum.github.io/liaise/guide/testing-your-code/#testing-a-pager)).
- The docs site has Markdown copies for agents: `/llms.txt`, `/llms-full.txt`, and a `.md` copy of every docs page, linked from the page as "View as Markdown".

Sizes, gzipped: a REST-only import is 7.1 kB (was 7.0 kB), 9.7 kB with `poll` and `pollUntil` (was 9.4 kB), and 10.0 kB with `createPager` (was 9.9 kB). A GraphQL-only import (`createGraphQL`, `Operation`, `gql`) is 5.4 kB, measured for the first time. The core entry is 14.5 kB (was 13.7 kB), and 16.3 kB with all the middleware (was 15.0 kB).

## [5.4.0] — 2026-11-09

Adds `createPager()`, which holds the page a screen shows, and `truncated` on what `paginate` returns, which tells a walk that `maxPages` cut short from one that finished.

### Added

- **`createPager(endpoint, params, options)`** holds the page a screen shows, moves it, and keeps a frozen `state` that a UI subscribes to. It takes any `createApi` endpoint or `createGraphQL` operation. `toParams` makes a numbered pager, where `goTo(page)` opens any page; `next` makes a cursor pager, with Previous through the pages already seen, and `from` and `prev` for a cursor kept in the address; adding `items` to either makes one growing list for infinite scroll, which `restore` brings back after a reload. Pages already shown come back from a cache without a request, and `setParams` starts again at page 1 for a filter change. Creating a pager sends nothing, and it never throws ([createPager()](https://iremlopsum.github.io/liaise/reference/pager/), [Pagination](https://iremlopsum.github.io/liaise/guide/pagination/#going-straight-to-a-page)).
- **The latest move wins, per pager.** A move cancels the request the same pager started for the move before it, and a reply that arrives anyway never changes the state. The overtaken move resolves with `kind: 'abort'`. Only the pager's own requests are cancelled: two pagers over one endpoint, a `paginate` walk and a plain call never cancel each other, and with `share: true` an overtaken move leaves only the pager's part of the shared request.
- **`truncated` on what `paginate` returns.** Once the loop has ended, `pages.truncated` is `true` when `maxPages` stopped the walk and your `next` says there was another page, and `false` when the pages ran out, an error page ended it, or the cap landed on the last page. It sends no request: it calls your `next` once, on the first read, and remembers the answer ([When to stop](https://iremlopsum.github.io/liaise/guide/pagination/#when-to-stop)).
- **New exports:** `createPager`, and the types `Pager`, `PagerState`, `PagerOptions`, `NumberedPagerOptions`, `CursorPagerOptions`, `ListOptions`, `PagerBaseOptions` and `Pages`. `paginate` now returns `Pages<R>`, a subtype of the async generator it returned before, so existing code compiles unchanged.

### Documentation

- Pagination has the pager: a numbered pager, Previous and Next over cursors, infinite scroll that restores, GraphQL, React, Vue and Svelte wrappers, and what happens when a reply arrives late. The reference page lists every option, every field of the state, every method and every way a move resolves. The playground has a pager example.

Sizes, gzipped: a REST-only import is 7.0 kB and 9.4 kB with `poll` and `pollUntil`, both unchanged, because the pager is left out of any bundle that doesn't import it. Importing `createPager` makes REST plus the pager 9.9 kB. The core entry is 13.7 kB (was 11.4 kB), and 15.0 kB with all the middleware (was 12.7 kB).

## [5.3.1] — 2026-10-08

Fixes an array passed as params, which was sent as an object with index keys. An array on a request whose params go in the query string is now refused; see [MIGRATION.md](./MIGRATION.md#upgrading-to-531).

### Fixed

- **An array as params was sent as an object with index keys.** `defineRequest<Result, Item[]>()` compiles, but `api.createItems([{ name: 'a' }, { name: 'b' }])` sent the body `{"0":{"name":"a"},"1":{"name":"b"}}`, and an empty array sent no body at all. An array is now sent as a JSON array body, `[{"name":"a"},{"name":"b"}]`, with `Content-Type: application/json`, and `[]` is sent as `[]`.
- **An array as params on a `GET` or `DELETE` built `?0=a&1=b`.** It is now refused with a `'network'` error whose `TypeError` says to put the array in an object, such as `{ ids: [...] }`, and nothing is sent. The same goes for any request whose params go in the query string (`bodyAs: 'query'`). An array can't fill path params either, so a call to a path with params is refused, as it was before.

### Documentation

- Sending data has a tested example of request bodies: a `PATCH` whose path param is left out of the body, a nested JSON body, and an array body sent to a path with a fixed query string. It says how to send a query value that changes per call alongside a body (a middleware that changes `ctx.request.url`).

Sizes, gzipped, are unchanged: a REST-only import is 7.0 kB, and 9.4 kB with `poll` and `pollUntil`. The core entry is 11.3 kB, and 12.6 kB with all the middleware.

## [5.3.0] — 2026-10-07

Adds `withHeaders()`: a copy of a client that also sends some headers, such as a user's cookie on a server.

### Added

- **`withHeaders(client, headers, options?)`** returns a copy of a REST or GraphQL client whose calls also send `headers`. The original is unchanged. The headers act as client headers: an endpoint's own headers still win over them, and a call's headers win over everything. Copies chain, and `getHeaders()` on a copy includes them. A copy's headers are read once, when the copy is made: changing the object you passed afterwards changes nothing. Everything else — middleware, `onError`, `log`, `timeout`, `fetch`, `fetchOptions` — is the client's, which is safe because `share` and the cache compare the headers a call sends ([withHeaders()](https://iremlopsum.github.io/liaise/reference/withheaders/)).
- **`dedupe` works across copies that add the same headers**, and where polls are shared (browsers, React Native) so do polls, however often a copy is rebuilt (a copy made inside a React component is rebuilt on every render), and copies that add different headers never cancel or share. `{ dedupe: false }` turns `dedupe` off for a copy, which suits a server.
- **It never throws.** An invalid header value fails each call through the copy as a `'network'` error. A single endpoint or a number is a type error. Something that isn't a client but looks like one, such as a plain object or a spread copy `{ ...api }`, gets a stand-in whose calls fail as `'network'` errors that say so, and so does hostile input such as a revoked Proxy or a throwing getter.

### Documentation

- The recipe "One /me per page view on the server" uses a copy per page view instead of a per-call header.

Sizes, gzipped: a REST-only import is 7.0 kB (was 6.8 kB), and 9.4 kB with `poll` and `pollUntil` (was 9.2 kB). The core entry is 11.3 kB (was 10.6 kB), and 12.6 kB with all the middleware (was 12.0 kB). REST-only grew even for code that doesn't import `withHeaders`, because the state a copy needs is built into every client.

## [5.2.1] — 2026-10-07

Fixes a `:name` in a path being filled where the types said it couldn't be. Two path shapes that used to build a wrong URL are now refused; see [MIGRATION.md](./MIGRATION.md#upgrading-to-521).

### Fixed

- **A `:name` in the middle of a path segment was filled.** The types and the check for unfilled path params only count a `:name` that starts a segment, but the URL was built by filling one anywhere: `path: '/v1/documents:batchGet'` called with `{ batchGet: 'yes' }` sent `/v1/documentsyes`. A `:name` is now filled only where it starts a segment, so `/v1/documents:batchGet` and `/time/12:30` are sent as written. A call that passes a param named after a `:name` in the middle of a segment, such as `/items/v:version` with `{ version: '2' }`, is refused with a message that says to move the `:name` to the start of a segment. Before, the value was filled in; without the refusal it would have gone to the query string or the body instead.
- **A `:name` in a path's query string built a broken query.** `path: '/v2/simple/price?:qs'` typed its params as `{}`, sent `?:qs` as text when called without `qs`, and with `qs` encoded the whole value into one parameter (`price?ids%3Dbitcoin%26…`). A `:name` right after `?`, `&` or `=` is now refused on every call, and `defineRequest` refuses it at compile time. Query params go in the second type argument: `defineRequest<Price, { ids: string }>()({ method: 'GET', path: '/v2/simple/price' })`.

Both refusals return a `'network'` error with a `TypeError` in `error.body` that says what to change, and nothing is sent ([Colons in a path](https://iremlopsum.github.io/liaise/reference/behaviour-in-detail/#colons-in-a-path)).

### Documentation

- Handling errors said the message of every refused call ends in "so the call was not sent". Most don't; it now says the message names what liaise refused and what to change.

Sizes, gzipped: a REST-only import is 6.8 kB (was 6.5 kB), and 9.2 kB with `poll` and `pollUntil` (was 8.9 kB). The core entry is 10.6 kB (was 10.4 kB), and 12.0 kB with all the middleware (was 11.7 kB).

## [5.2.0] — 2026-10-07

Adds polling, `fetchOptions` for `credentials`, `mode`, `cache` and the rest of `RequestInit`, and a client's own `fetch`. `cacheMiddleware` now caches only `GET` and `HEAD` unless you say otherwise; see [MIGRATION.md](./MIGRATION.md#upgrading-to-520).

### Added

- **`poll` and `pollUntil`** ([Polling](https://iremlopsum.github.io/liaise/guide/polling/)). Both take any endpoint from `createApi` or `createGraphQL`.
  - `poll(endpoint, params, callback, { every })` asks at once, then again `every` ms after each answer, and hands every `Result` to the callback until `stop()` or its `signal`. Requests never overlap.
  - `pollUntil(endpoint, params, { every, until, giveUpAfter })` resolves once and never rejects. It resolves with the first success `until` accepts, an error that waiting can't fix (a 4xx other than 408 and 429, a GraphQL error, `'parse'`, `'middleware'`), a `'timeout'` after `giveUpAfter`, or an `'abort'` from its `signal`.
  - A failure keeps polling, with longer waits. A `Retry-After` on a 429 or a 503 is honoured.
  - In a browser, polling pauses while the tab is hidden (`inBackground: true` keeps it going), and callers asking one endpoint the same thing share one request loop. On a server each caller gets its own, because sharing is decided before your middleware adds a user's credentials.
- **`fetchOptions`** on `createApi`, `createGraphQL`, an endpoint or `Operation`, and a call ([Cookies and other fetch options](https://iremlopsum.github.io/liaise/guide/defining-endpoints/#cookies-and-other-fetch-options)). It takes `credentials`, `mode`, `cache`, `redirect`, `keepalive`, `priority` and anything else `RequestInit` has, except `method`, `headers`, `body` and `signal`, which liaise sets itself. Levels merge field by field, the most specific winning, and middleware reads and changes them as `ctx.request.fetchOptions`. Calls whose options differ never `share` a request. New type: `FetchOptions`.
- **A client's own `fetch`:** `createApi({ fetch })` and `createGraphQL({ fetch })`, for undici, a Cloudflare service binding (in a wrapper) or `mockFetch().fetch`. Without it, liaise uses the global `fetch`, looked up on every call, as before.
- **`cacheMiddleware({ methods })`:** the methods it caches. The default is `['GET', 'HEAD']`.
- **`RecordedCall.init`** in `liaise/testing`: a copy of the init `fetch` received, so a test can check `credentials` or `keepalive`.

### Changed

- **`cacheMiddleware` caches only `GET` and `HEAD` by default.** A call with any other method goes to the network and is never stored. Before, it cached any method, so a cached `POST` answered the next identical create with the first one's response. To keep caching a read sent as a `POST`, such as a search or a GraphQL query, pass `methods: ['POST']`.
- **The cache key includes the `fetchOptions` and the client's own `fetch`.** An object in the options, such as an HTTP agent, is compared by identity, and two clients with different `fetch` functions never share an entry. Clients on the global `fetch` share entries as before.

### Documentation

From an outside review of the docs site:

- Handling errors explains that a call liaise refuses to send, such as one with an `undefined` path param, comes back as `'network'` like being offline, and how to tell the two apart. GraphQL errors on a 2xx are listed under `'http'`, and the example `switch` is exhaustive.
- Retries show how to retry only the methods that are safe to send twice.
- Quick start sets a `timeout`, since there is no default, and calls `createUser`. It also says liaise is ESM only, which `moduleResolution` settings work, and which TypeScript versions it is tested with.
- Two recipes were wrong. The React hook showed the previous user after the `id` changed, and the per-attempt timeout replaced the caller's signal, so a cancel left the request running.
- New notes: `Request` hides the Fetch API's `Request`, typing an error body, GraphQL types are written by hand, and what liaise doesn't do (streaming responses, server-sent events, progress, WebSockets).
- The Compare page links to the site, and every size figure says which build it measures. The comparison was rerun on 5.2.0.
- Fixed: scrollbars in dark mode, tables on phones, and the playground showing a timed-out request as "cancelled".

Sizes, gzipped: a REST-only import is 6.5 kB (was 6.2 kB), and 8.9 kB with `poll` and `pollUntil`. The core entry is 10.4 kB (was 7.6 kB), and 11.7 kB with all the middleware (was 9.2 kB).

## [5.1.2] — 2026-10-07

Fixes `responseType: 'none'` calls that never settled on a cloned response, and moves the documentation to its own site.

### Fixed

- **A `responseType: 'none'` call could hang for good.** liaise cancels a body it doesn't read, and it waited for that cancel to finish. On a cloned `Response` the body is one branch of a tee, and its cancel doesn't settle while the other branch is unread, so the call never returned. `mockFetch` serves a static route as a clone, so a `'none'` endpoint against a static route hung in tests, and a fetch wrapper that clones responses would hang the same way. The cancel is now started without waiting; the body is still cancelled.

### Documentation

- **The docs moved to https://iremlopsum.github.io/liaise/.** It has guides, recipes and a reference with search, a playground that runs liaise in the browser (REST and GraphQL), and a comparison page built from the measured results. The README is now a short front page.
- **Fixed on the way** (these were wrong in the 5.1.1 README):
  - The GraphQL examples typed `data` as the selected object (`Category`). It is keyed by the root field (`{ category: Category }`), and an `Operation`'s `schema` validates that whole `data` object, so the schema example now wraps the inner schema.
  - When the URL couldn't be built, `error.request.url` is `baseUrl` plus the path template, not the bare template.
  - Request overhead: liaise ties plain fetch one request at a time; with 50 requests in flight, plain fetch handles about 6% more requests per second.

No action needed to upgrade.

## [5.1.1] — 2026-10-07

Fixes a GraphQL client split into `queries` and `mutations` when a query and a mutation share a name.

### Fixed

- **`gql.query.x` ran the mutation `x`.** `createGraphQL` merged the `queries` and `mutations` records by name, so a mutation replaced a query of the same name under both `gql.query.x` and `gql.mutation.x`: the query sent the mutation's document and reported the mutation's headers. Each side is now built from its own record.
- **A query and a mutation with the same name shared one `dedupe` lane.** A call to one could cancel an in-flight call to the other. They are now separate endpoints for `dedupe` and `share`; `requestName`, as middleware and the logger see it, is still the plain name.
- **The share-and-dedupe check missed a query hidden by a same-named mutation.** `createGraphQL` now checks each record on its own, so that configuration mistake is refused at construction as documented.

No action needed to upgrade: only clients that reused a name across `queries` and `mutations` behave differently, and they were not doing what their code said.

The core entry is 7.6 kB gzipped (was 7.5 kB); a REST-only import is unchanged at 6.2 kB.

## [5.1.0] — 2026-10-04

Fixes a security bug in `share`: on a server, one user's response could be handed to
another. Also adds GraphQL `share`, a `timeout` option, a `log` option and
`getHeaders()`. See [MIGRATION.md](./MIGRATION.md#upgrading-to-510).

### Security

- **`share` now compares what is actually sent.** It used to compare the call's
  params and per-call options and ignore what middleware added. On a server, a shared
  client whose middleware adds the current user's credentials (a cookie or an
  `Authorization` header read from the request in flight) could therefore treat two
  users' calls as the same call and hand one user's response to the other. That can
  no longer happen: two calls share only when the method, the final URL, the headers
  after middleware and the body are the same. Each caller runs its own middleware
  and gets its own `Result`; only the network request is shared.

### Fixed

- **A body that arrived whole is not reported as `'abort'`.** If the signal aborted
  after the response body was fully received but before it parsed, and the parse then
  failed, the call returned `kind: 'abort'`. It now returns `kind: 'parse'` for a 2xx
  response, and `kind: 'http'` with `body: null` for a non-2xx one.

### Added

- **GraphQL `share`** on an `Operation`, with the same semantics as REST. `share`
  and `dedupe` on one operation throw at `createGraphQL`, as they do at `createApi`.
- **`timeout` on `createApi` and `createGraphQL`.** There is no default. The first
  defined level wins: call, then endpoint (or operation), then client. `0` opts out
  and stops the fallback.
- **`log` option on both clients.** Off by default. `log: true` prints a line around
  each call; `{ enabled, data }` turns it off with `enabled: false` and prints the
  data with `data: true`. It wraps the whole call, including a call a deadline ends,
  and a call that joined a shared request is tagged `, shared`. It is not a
  middleware.
- **`logMiddleware({ enabled, data })`.** `middleware: [logMiddleware]` works
  unchanged.
- **`getHeaders()` on every generated method**, REST and GraphQL, including the
  query and mutation split. It returns configuration headers only: the client's merged with the endpoint's, the
  endpoint winning, names lowercase. Per-call headers, headers a middleware adds and the
  derived `Content-Type` are not included. An invalid configured header gives `{}`.
- New type exports: `LogOptions` (core) and `LogMiddleware` (`liaise/middleware`).

### Changed

- **Middleware runs for every caller that joins a shared request.** A middleware
  with a side effect now counts once per caller, not once per network request.
- **`logMiddleware` prints a line pair per caller on a shared endpoint**, tagged
  `, shared`.
- **Calls with identical per-call headers or middleware now share.** Before, they
  never did. Per-call headers that differ still do not share.
- **`retry()` on a shared result uses the caller's own options**, not the first
  caller's.
- **Each sharer gets its own copy of JSON and text data.** Code that relied on two
  sharers receiving the same object (`a === b`) now sees `false`. A `Blob`,
  `ArrayBuffer` or `FormData` is still one object.
- **Calls whose per-call headers differ only in a tracing header now share**, sending
  the first caller's values. The tracing headers are `traceparent`, `tracestate`,
  `baggage`, `sentry-trace`, `x-request-id` and `x-correlation-id`.
- **Params that used to decline sharing are compared as sent.** A `BigInt`, an object
  with hidden state, a nested `Map` or `Set` and `FormData` params share when the
  bytes sent are identical. A `FormData`, `Blob`, `ArrayBuffer`, typed array,
  `DataView` or stream body never shares.
- **JSON bodies and GraphQL variables with the same keys in a different order no
  longer share**, because they are different bytes.
- **`onError` runs once per failed shared request.** A shared request that hangs until
  the endpoint or client deadline reports once, and a later, different failure reports
  too. A per-call timeout or abort stays the caller's own.
- **A hung middleware under `share` reports once per caller**, since each caller runs
  its own pipeline.
- **Under `share`, a per-call timeout bounds that caller's own pipeline** and beats the
  endpoint's for that caller. The endpoint or client timeout bounds the shared request
  from when it was sent.
- **A middleware that replaces `ctx.request.signal`, under `share`:** the caller's own
  signal and the installed one each release only that caller. The shared request
  listens only to its refcount and its own deadline.

## [5.0.3] — 2026-10-04

A documentation release. Nothing in the package's behaviour changes. See
[MIGRATION.md](./MIGRATION.md#upgrading-to-503).

### Documentation

- **The README is reorganised around what you need first.** It now runs from the
  problem, to a quick start, a guide, tested recipes and a comparison, and ends with
  a complete reference. Every recipe in it runs as a test in CI, and
  `npm run docs:check` fails if the README copy drifts from that test.
- **`src/types.ts` comments corrected.** More than ten stale or wrong comments,
  including the claim that a raw string param is never shared, and a comparison of
  timeouts with axios, XHR and got that the project cannot support, which is removed.

### Fixed

- **The `share` option's type documentation no longer lists signal-replacing
  middleware as a known limitation.** It was fixed in 3.0.0 (the shared signal is
  re-merged when a middleware replaces `ctx.request.signal`), and an existing test
  pins it.

### Added (repository only, not in the package)

- `compare/`, a rerunnable comparison of fetch, axios, ky, ofetch and liaise. The
  README's comparison section is generated from it.
- `npm run docs:check`, which fails when a README recipe drifts from its test or an
  in-page link has no heading.
- Tests for behaviour the README states: a throwing middleware gives
  `kind: 'middleware'` with `status: 0`; a caller's cancel still ends the call as
  `'abort'` when a middleware replaces `ctx.request.signal`, without aborting the
  request itself; a header added by middleware is not part of the `share` key;
  and the defaults of `retryMiddleware` (`max` 3, `baseDelay` 250,
  `maxDelay` 30000) and `cacheMiddleware` (`ttl` 5 minutes, `maxSize` 50).

## [5.0.2] — 2026-10-04

### Fixed

- **A path parameter with no usable value is refused instead of sent.** A token
  was filled with `String(value)` unchecked, so `getUser({ id: undefined })` on
  `/users/:id` fetched `/users/undefined`, and `null`, `''`, an object or an array
  built `/users/null`, `/users/`, `/users/%5Bobject%20Object%5D` or `/users/1%2C2`.
  The usual cause is a component rendering before the id has loaded. Such a call
  now returns an error Result (`kind: 'network'`, a `TypeError` naming each bad
  param, e.g. `Path parameter "id" is undefined in path "/users/:id", so the call
  was not sent.`) and nothing reaches the server. Accepted values are non-empty
  strings, finite numbers, bigints and booleans; a `Date` is refused with a hint
  to convert it first (`toISOString()` or `getTime()`), as in a query string.
  `NaN` and `Infinity` are refused too. See
  [MIGRATION.md](./MIGRATION.md#upgrading-to-502).

### Changed

- The README's size figures are re-measured with `npm run size`: about 5.8 kB
  gzipped for a REST-only import, 6.9 kB for the core entry, 8.0 kB with all
  middleware (the new check and its error messages add about 0.2 kB).

## [5.0.1] — 2026-10-03

A bug-fix release from an audit of 5.0.0. Nothing in the API changes; a few calls
that used to send the wrong thing, or nothing, now send the right thing or say why
they cannot. See [MIGRATION.md](./MIGRATION.md#upgrading-to-501).

### Fixed

- **Typed arrays, `DataView`, `Buffer` and `ReadableStream` are sent as real
  binary bodies.** They fell through to `JSON.stringify`, so a `Uint8Array([1, 2])`
  arrived as `{"0":1,"1":2}`. They now go to `fetch` as they are, with
  `Content-Type: application/octet-stream`; a stream is sent with `duplex: 'half'`
  set for you. A stream can be read once, so a retry (`retryMiddleware`,
  `result.retry()`) now returns an error Result saying it cannot be resent, where
  it used to send an empty body.
- **Params that used to send nothing now send what they hold, or are refused.**
  A `Map` with string keys is the object it spells; a class with only `toJSON()`
  is sent as its JSON (body only). A `Set`, a bare `Date`, a `Map` with non-string
  keys and a class with no fields return an error Result (`kind: 'network'`, a
  `TypeError` naming the type) instead of leaving with an empty body. A typed
  array, `DataView`, stream or `toJSON`-only class on a request whose params go in
  the query string (a GET) is refused for the same reason.
- **Abort listeners no longer accumulate on a long-lived caller signal.** Each
  call with `dedupe`, `timeout` or `share` (and each GraphQL call) left a listener
  on the caller's `AbortSignal`, so a component-scoped controller used for many
  calls grew without bound. The merged signals are now released when the call
  settles. One consequence: after a call settles, a later abort of the caller's
  signal no longer reaches that call's `ctx.request.signal`, so fire-and-forget
  middleware work still holding it is no longer cancelled by the caller.
- **`cacheMiddleware` keys on more than name and params.** The key was the request
  name plus params, so a second user's call could be served the first user's
  cached `/me`, and one `Request` used with two base URLs shared entries. The key
  is now request name, method, URL (query string included, its pairs sorted by
  name), params, and every request header except `Content-Type`. A warm cache is cold once after
  upgrading, and a middleware placed before the cache that adds a per-call unique
  header (a request ID) now makes every call a miss; place it after.
- **A path token can no longer be hit by an unrelated param key.** Substitution
  built a regular expression from each param key, so a key like `a.b` could fill
  the token `:aXb`. Tokens are now scanned from the template, using the documented
  grammar `[a-zA-Z0-9_]`. A template like `/x/:a-b` with a key `a-b` used to
  resolve by accident; the scan reads the token as `:a` followed by `-b`, finds no
  `a` key, and the call now returns an error Result (a `TypeError`, "Unresolved
  path parameter :a…"). Use only `[a-zA-Z0-9_]` in path token names and their keys.
- **A `Date` in a query string is reported as a `Date`.** The error said a nested
  object was not allowed; it now names the `Date` and suggests `toISOString()` or
  `getTime()`. It is still refused.
- **A header name repeated within one source is joined, not overwritten.** Two
  entries for one name in an array of header pairs kept only the last; they are now
  joined as `a, b`, as the platform's `Headers` does. So are case-variant
  duplicates inside one record (`{ Accept: 'a', accept: 'b' }` sends `a, b`). A
  later source still replaces an earlier one.
- **`timeout` works where `AbortSignal.timeout` does not exist** (React Native's
  Hermes). A fallback built from `AbortController` and `setTimeout` is used. The
  result is `kind: 'timeout'` where the runtime's `AbortController` carries abort
  reasons (Node's does; this is what the tests cover), and possibly `'abort'`
  where it ignores them. Not tested on a device. Nothing global is patched.
- **A call with no params is no longer keyed the same as a bare `[undefined]`
  param.** For `share` and `cacheMiddleware` the two collided, so one could be
  handed the other's response.

### Changed

- **The README's size numbers are measured, and CI enforces them.** The old
  "2.9 kB / 4.4 kB gzipped" had gone stale and understated the bundle. `npm run size`
  now bundles each entry with esbuild and reports gzip and brotli: about 5.6 kB
  gzipped for a REST-only import, 6.7 kB for the core entry and 7.8 kB with all
  middleware. CI fails if one grows past its budget. `esbuild` is a new
  devDependency; the package still has no runtime dependencies.

## [5.0.0] — 2026-10-03

**Renamed from `@iremlopsum/apify` to `liaise`.** Same code, same API, full git
history; the repository moves from `iremlopsum/apify` to
[`iremlopsum/liaise`](https://github.com/iremlopsum/liaise). This is a major
version because the package name and one piece of observable output change — no
function, option or type does. See [MIGRATION.md](./MIGRATION.md#upgrading-to-500).

### Changed

- **The package is published as `liaise`.** The three entry points become
  `liaise`, `liaise/middleware` and `liaise/testing`.
- **`logMiddleware` and `cacheMiddleware` log with a `[liaise]` prefix.**
  `logMiddleware` writes `[liaise] → GET getItems /api/items` and
  `[liaise] ← getItems OK (142ms)` where it wrote `[apify] …`;
  `cacheMiddleware({ debug: true })` writes `[liaise cache] HIT` / `MISS` where it
  wrote `[apify cache] …`. Anything that filters or parses those lines needs the
  new prefix.

## [4.4.3] — 2026-10-03

### Fixed

- **`share` and `cacheMiddleware` no longer hand one caller another caller's
  response when params carry a `Date`, `Map`, `Set`, `ArrayBuffer`, BigInt or
  a class instance with private state below the top level.** The key that
  decides whether two calls are the same request fell through to
  `Object.keys()` for any object, which is empty for all of those, so two
  different requests keyed as `{}` — or, for a BigInt anywhere, as one shared
  sentinel. 2.2.1 had closed this at the top level only. The key is now built
  by content at every depth: anything with `toJSON` by what it returns (a
  `Date` keys as its ISO string), `Map`, `Set` and typed arrays by their
  entries, and `undefined` members dropped as `JSON.stringify` drops them. A
  value that cannot be keyed soundly — a BigInt, an `ArrayBuffer`, `Blob`,
  `FormData` or `URLSearchParams`, a circular structure, or an object with no
  enumerable state — now declines at any depth: that call is neither shared
  nor cached. Two consequences you can observe: calls that were wrongly
  coalesced or cached together now go out separately, and `{ a: undefined }`
  and `{}` now share one key. A top-level `Map`, `Set` or `Date` param, which
  was never shared or cached before, now is, by content. The GraphQL client is
  covered through `cacheMiddleware` on its variables. See
  [MIGRATION.md](./MIGRATION.md#upgrading-to-443).

### Internal

- `stableStringify` and `isOpaqueParams` are replaced by one function,
  `stableKey` (`src/utils/stable-key.ts`), the single source of truth for
  what `share` and `cacheMiddleware` treat as the same request. Not exported.

## [4.4.2] — 2026-09-23

### Fixed

- **`timeout` and a caller's `signal` now settle a call whose middleware hangs.**
  `timeout` is documented as covering the entire middleware chain, but it only
  took effect once a middleware called `next()` and the request reached `fetch`.
  A middleware awaiting something that never settled — a stalled auth-token
  refresh is the realistic case — left the call pending forever: no `Result`, no
  `onError`, no timeout. Aborting `CallOptions.signal` did not help either. Both
  clients were affected, and every entry point: unshared, `dedupe: true`, and
  `share: true` — where a hung shared chain also kept its slot forever, and a
  sharer's longer per-call `timeout` outlasted the shorter `RequestConfig.timeout`
  it is documented to be bounded by.

  Now, once the operation's own signal aborts, the chain gets one macrotask to
  answer by itself; if it has not, the call settles with the same `Result` an
  aborted `fetch` produces — `kind: 'timeout'` (reported to `onError` once) or
  `kind: 'abort'` (not reported), `status: 0`, classified by provenance as
  before. The grace period is what keeps every chain that *does* respond to the
  abort — `fetch` rejecting, a middleware rethrowing the reason, a fallback
  middleware serving a cached response — on exactly the `Result` it produced
  before.

  The stalled middleware keeps running, since a promise cannot be cancelled. What
  it later returns or throws is discarded, and a `next()` it calls after the call
  has settled sends no request and registers nothing with `dedupe` — it returns
  the `Result` the caller already has. Under `dedupe: true`, a newer call
  superseding one parked in response-side middleware settles it as `'abort'`,
  and a request still in flight when the backstop settles the call is aborted
  rather than left running with nothing able to cancel it.

  The same rule applies to anything else the signal does not reach: slow
  response-side middleware, an async schema validator, or a `fetch` that
  ignores its signal can no longer deliver a result after the deadline. See
  MIGRATION.md.

  No timer is armed for a call whose signal never aborts, no listener outlives
  the call, and the post-execution hook runs at the same microtask as before —
  share-site reporting depends on that ordering.

- **`result.retry()` called with arguments no longer drops the caller's own
  `signal` and `timeout`.** `retry` was the internal `execute` function itself,
  so `[r].map(r.retry)` or `retry({})` delivered the argument into a parameter
  reserved for the share tracker's signal — which marks the run as shared, and a
  shared run's budget deliberately excludes the caller's own signal and per-call
  timeout. `retry` now takes no arguments and ignores any it is given.

- **`mockFetch` (`./testing`) honours `init.signal`.** It never looked at the
  signal, so a stalled route could not be aborted and a consumer could not test
  their own timeout or cancellation handling through the stub. It now rejects
  with `signal.reason`, as real `fetch` does — for a signal already aborted and
  for one that aborts while a handler is pending. An aborted call is still
  recorded and counted, and does not use up a response from a sequence.

### Documentation

- **The README's "Sharing → Known limitation" paragraph is gone.** It said a
  signal-replacing middleware was not re-merged with the share refcount; it has
  been, and a test pins it. The paragraph now says so.

- **`ctx.request.signal` is described accurately.** The README said it holds
  "whatever the caller passed as `options.signal`"; it holds the caller's signal
  merged with any `timeout`, and under `share` with the refcount.

## [4.4.1] — 2026-09-19

### Fixed

- **`error.request.url` now reports the substituted URL when a fragment is
  refused.** It used to report the raw path template — `'/users/:id#f'` rather
  than `'/users/42#f'` — because `buildUrl` refused the fragment before
  substitution ran. This was 4.4.0's documented "Known gap"; it is the same
  `:id`-reaching-telemetry defect 4.0.2 removed from the middleware path,
  surviving on the one error path that could still produce it.

  The fragment is now detected where it always was and thrown after
  substitution. Detecting early preserves precedence — a fragment is wrong for
  every call, an unfilled `:token` only for this one — so a config broken both
  ways still reports the fragment first, exactly as before.

  The error *message* is unchanged and still names the original `path` or
  `baseUrl`. The two fields answer different questions: the message says what to
  edit, the URL says what was called.

### Unchanged, now pinned

- **A `#` inside a param value is data, not a fragment.** `encodeURIComponent`
  escapes it to `%23`, so `{ id: 'a#b' }` sends `/users/a%23b` and is not
  refused. This was the question 4.2.1 left open; refusing it would have broken
  legitimate params. Now covered by a test.

## [4.4.0] — 2026-09-19

### Added

- **A fragment in a `defineRequest` path literal is now a compile error.**
  4.2.1 made the runtime refuse a `#` in a `path` or `baseUrl`, because `fetch`
  never transmits a fragment. That left the type accepting what the runtime
  rejects — `defineRequest()({ path: '/docs#section' })` compiled, and the
  endpoint then failed on every call.

  ```ts
  defineRequest<Doc>()({ method: 'GET', path: '/docs#section' })
  //                                          ^ Property '__fragmentInPath' is missing:
  //                                            a URL fragment is never sent to the server
  ```

  The guard **fires only on a literal**. A path assembled at runtime, a
  `RequestConfig`-typed variable, and a spread of one all still compile and are
  caught by the runtime error instead — the same permissiveness constraint that
  sank the 3.1.0 `responseType: 'none'` guard attempt. `new Request` has no
  equivalent check because it takes no path literal.

  **This can turn a previously-compiling build red.** See
  [MIGRATION.md](./MIGRATION.md#upgrading-to-440) — the rejected code was
  already failing at runtime on every call.

### Fixed

- **`joinUrl` composes a URL fragment structurally, like it already does the
  query string.** `buildUrl` refuses a fragment, which sends `urlForError` down
  its `joinUrl` fallback — and that fallback still concatenated, leaving the
  base's fragment mid-string. `'https://api.test/v1#f'` joined to `'/items'`
  produced `'.../v1#f/items'`, which parses to pathname `/v1`: the reported URL
  named an endpoint the call was never for. It now produces
  `'https://api.test/v1/items#f'`.

  Diagnostic only — `error.request.url`, never a URL that reaches the network,
  since the request is refused either way. But it is the same class of mangled
  output 4.2.1 removed from the request path, and a report that resolves
  somewhere else is worse than no report.

  The fragment splits **before** the query, and the two are not interchangeable:
  RFC 3986 orders a URL `path?query#fragment`, so a `?` after a `#` belongs to
  the fragment. Splitting the query first read `#f?x=1` as a query string that
  is not one and re-emitted it as a real one.

### Known gap

- For a path template **with params**, `error.request.url` on the fragment
  failure still reports the raw `:id` template rather than the substituted
  value, because `buildUrl` throws before substitution runs. Pinned by a test.
  Closing it means letting the fragment check run after substitution, which
  changes `buildUrl`'s shape rather than `joinUrl`'s. **Closed in 4.4.1.**

## [4.3.0] — 2026-09-19

### Added

- **`paginate()` — walk a paginated endpoint as an async iterator.** Yields one
  `Result` per page, so the shape is the same one every other entry point
  returns.

  ```ts
  for await (const page of paginate(api.listItems, { limit: 50 }, {
    next: (p, prev) => p.data.cursor ? { ...prev, cursor: p.data.cursor } : undefined,
  })) {
    if (page.error) break
    render(page.data.items)
  }
  ```

  `next` returns the **next params**, not a cursor. Returning a cursor would
  leave this library deciding where to put it — `cursor`, `page_token`,
  `after` — and a config option per API in existence is the outcome
  `buildUrl`'s refusal to guess a nested-query-string format already rejected.
  The previous params arrive as the second argument, so cursor, offset and
  `Link`-header paging are all the same spread.

  An error page is yielded and ends the walk: there is no data to read the next
  cursor from. `maxPages` is available and has no default, because a silent
  truncation at an invented ceiling is indistinguishable from reaching the last
  page. Any `CallOptions` apply to every request, so one signal cancels the
  crawl.

  A `next` that throws propagates to the caller rather than becoming a
  `Result` — it runs inside their own `for await`, and a `Result` would need an
  error kind that fits nothing while hiding the stack that identifies the bug.

  Standalone, not a method on generated endpoints: `createApi` and its types are
  unchanged, and the import costs nothing to anyone who does not use it.

## [4.2.1] — 2026-09-19

Two URL-composition fixes. Both produced strings that looked plausible and
resolved to the wrong request, so neither was visible without inspecting what
the network layer actually parsed.

### Fixed

- **A `baseUrl` carrying a query string no longer swallows the path.**
  `baseUrl: 'https://api.test/v1?key=abc'` with `path: '/items'` built
  `https://api.test/v1?key=abc/items` — which resolves to path `/v1`, so the
  request went to a different endpoint entirely, silently. The path is now
  joined onto the base path and the query strings are merged, base params first:
  `https://api.test/v1/items?key=abc&page=2`.

- **A URL fragment in a `path` or `baseUrl` is now refused.** A fragment is
  never transmitted, so one in a request URL could not do what it appeared to —
  and it silently discarded the query string: `'/docs#section'` with
  `{ page: 2 }` built `'/docs#section?page=2'`, which the network layer reads as
  path `/docs` with no query at all. `page=2` never left the client.

  It is refused rather than stripped, because stripping hides the mistake and
  leaves a line of code that does nothing. The failure is a `Result`, not a
  throw. See [MIGRATION.md](./MIGRATION.md) — this is the one change that needs
  action, and only if a `#` appears in one of your templates.

## [4.2.0] — 2026-09-18

### Added

- **Optional response validation against a Standard Schema validator.** Pass
  `schema` on a request or a GraphQL operation and the successful response is
  validated before it reaches you. Zod, Valibot and ArkType all implement the
  interface; apify takes no dependency on any of them, because Standard Schema
  is an interface rather than a package.

  On the REST side the schema also **supplies the response type**, so
  `defineRequest()({ method, path, schema })` needs no type argument at all —
  which is what the curried factory added in 4.1.0 was for. Passing both a
  schema and an explicit response type is a compile error, even when the two
  agree: the failure that guards against is the schema changing later while the
  explicit type quietly does not.

  `data` is the schema's **output**, so transforms, coercions and defaults
  apply — `z.coerce.date()` gives you a `Date`. This means `data` is no longer
  byte-identical to the response body when a schema transforms.

  A refusal is a `kind: 'parse'` error with the validator's issues in
  `error.body` and the response's own status, matching every other parse error:
  the server answered, we could not accept the answer. A validator that throws
  rather than returning issues is reported the same way.

  Only the success body is validated; a non-2xx body is left alone. On the
  GraphQL client the response type stays explicit — only `defineRequest` infers.

## [4.1.1] — 2026-09-18

### Fixed

- **`defineRequest` now infers a path parameter that starts the path.** A `path`
  of `':id'` or `':id/foo'` — the token at the very start of the string —
  inferred no parameters at all, while the request still required one and failed
  at runtime with `Unresolved path parameter :id`.

  4.1.0 anchored the type-level parser to a preceding `/`, mirroring the rule
  that stops a colon *inside* a segment (`/v1/documents:batchGet`, `/events/at/12:30`)
  being read as a parameter. But the runtime anchors to the start of each
  `/`-separated segment, and the first segment begins at the start of the string
  whether or not a slash precedes it — so a leading token was a parameter to the
  request and not to the type.

  A missing leading slash is now normalised before anchoring, making the type's
  rule exactly equivalent to the runtime's. Paths that begin with `/` — every one
  in this project's documentation and tests — are unaffected, as is a path like
  `'users/:id'`, whose token was already preceded by a slash.

## [4.1.0] — 2026-09-18

### Added

- **`defineRequest()` — path parameters are now inferred from the `path`
  literal.** `defineRequest<User>()({ method: 'GET', path: '/users/:id' })`
  produces an endpoint whose params are `{ id: string | number }`, so calling it
  with the wrong key is a compile error instead of a runtime throw from
  `buildUrl`. Params the path does not name go in a second type argument:
  `defineRequest<Repo[], { page?: number }>()`.

  The two calls are load-bearing. TypeScript has no partial type-argument
  inference, so if the response type and the config were arguments to one call,
  supplying the response type explicitly would stop the path from being inferred,
  and the checking would quietly do nothing. Splitting them keeps the response
  type explicit and the path inferred.

  It also enforces `responseType: 'none'`, which `new Request` could only
  document — a guard attempted in 3.1.0 and dropped, because an overload pair
  falls through to the general signature and so rejects nothing.

  Purely additive. `new Request(...)` is unchanged and not deprecated, and
  `createApi` is untouched — `defineRequest` returns an ordinary `Request`.

### Fixed

- **Query params are appended with `&` when the URL already carries a query
  string.** A `path` template with its own query string — `'/search/:q?x=1'` —
  previously produced a second `?`: `/search/hi?x=1?page=2`. Path substitution
  was always correct; only the append assumed no `?` was present yet.

  A `baseUrl` carrying a query string is a separate and wider problem in
  `joinUrl`, which appends the path *after* the query, and is not addressed
  here.

## [4.0.2] — 2026-09-17

One fix, completing 4.0.1's work. No public API change, and no behavioural
change to any successful call.

### Fixed

- **`error.request.url` now reports the resolved, path-substituted URL on every
  error path that can name one.** Three paths previously carried the raw route
  template (`/users/:id`): a `share: true` caller giving up, `execute()`'s
  setup-error catch, and the share path's own setup catch. Grouping telemetry
  by that field produced two shapes for the same endpoint. 4.0.1 fixed the
  `'middleware'` paths; this completes the set.

  **Ordinary aborts were already correct** and are unchanged — a caller
  cancelling mid-flight, a dedupe supersede, and a middleware rethrowing the
  signal reason are all reclassified from the signal that cancelled them, and
  none of them reaches the default this release changes.

  The template still appears in the one case where it is the only honest
  answer: `buildUrl` itself threw, so no URL was ever resolved. An unresolved
  `:token` and a nested object reaching a query string both land there.

  Consumers asserting on the template string in their own tests will see a
  change. The value was wrong, and this is the same class of correction 4.0.1
  shipped as a patch.

## [4.0.1] — 2026-09-16

Three consistency fixes. No behavioural change to any successful call, and no
public API change — each fix replaces a wrong value with the right one.

### Fixed

- **`error.request.url` now reports the path-substituted URL on `'middleware'`
  failures.** It previously carried the raw route template (`/users/:id`) on
  that path while every other error path — `'http'`, `'parse'`, and network
  errors — reported the real address, so grouping telemetry by that field
  produced two shapes for the same endpoint. It remains the template for a
  `share: true` caller giving up — the only give-up path that reaches this
  code — and on the setup-error path: the resolved URL is built inside
  `execute()`, and both of those sites run in the outer closure, where it
  isn't in scope. Ordinary aborts — a caller cancelling mid-flight, a
  dedupe supersede — already reported the resolved URL, and still do.
- **A GraphQL `{ errors }` response now reports the response's own status.**
  It previously hardcoded `200`, so a GraphQL error arriving on any other 2xx
  reported a status the server never sent. `statusText` deliberately remains
  `'GraphQL Error'` — with `kind` reporting `'http'` for both GraphQL and HTTP
  failures, it is the only thing distinguishing them.

### Internal

- Coverage for a GraphQL response carrying an empty `errors` array, which
  falls past the errors branch into 4.0.0's no-data rule and reports `'parse'`.
  Correct since 4.0.0; previously unpinned.
- Two stale comments corrected to match behaviour already fixed: `syntheticResult`'s
  doc in `create-api.ts` (wrongly claimed `'middleware'` results still get the
  route template) and `GraphQLBaseConfig.onError`'s doc in `types.ts` (wrongly
  claimed GraphQL errors arrive only on HTTP 200). No behaviour changed.

## [4.0.0] — 2026-09-16

One rule: a success must carry data. Both clients now report a 2xx response
that carries none as a `kind: 'parse'` error rather than resolving with
`data: null`. See [MIGRATION.md](./MIGRATION.md#upgrading-to-400) — if you
declared `responseType: 'none'` on the endpoints 3.1.0's warning named, this
release is a no-op for you.

### Changed

- **BREAKING: an empty body under `responseType: 'json'` is a `kind: 'parse'`
  error.** Previously it resolved as a success with `data: null`, at every
  status including `204`. The error carries the response's own status (a `204`
  reports `204`, not `0`), keeps the `Response`, and puts the raw body text —
  `''` — in `error.body`. This is what makes `SuccessResult.data: TResponse`
  true rather than documented-as-false: 3.0.0 removed the `| null` that had
  been forcing consumers to check, so `data.deleted` against a `204` compiled
  clean and threw at runtime. Declare `responseType: 'none'` (available since
  3.1.0) on endpoints that answer with no body. There is no `204` special
  case, and a literal `null` body — valid JSON — still succeeds.
- **BREAKING: a GraphQL 2xx response carrying neither `data` nor `errors` is a
  `kind: 'parse'` error.** Covers an empty body, `{}`, a literal
  `{"data": null}`, and a non-object JSON root. `error.body` is the raw
  response text. GraphQL *errors* are unchanged: `{"data": null, "errors":
  [...]}` still reports `kind: 'http'`, with any partial result in
  `partialData`, since that branch runs first and is the spec-compliant shape
  for a field error.

### Removed

- **The one-time empty-body `console.warn` from 3.1.0.** Its success condition
  no longer exists. `responseType: 'none'`, which it pointed at, is permanent.

### Unchanged

- **Non-2xx responses.** Both clients still read and parse an error body for
  `error.body`, on `'none'` as on `'json'`, and an empty error body is still a
  `'http'` error — not a `'parse'` one. 4.0.0 changes what a *success* means
  and nothing else.
- **Public types.** `ResponseType` already had `'none'` and `ApiErrorKind`
  already had `'parse'`; no type was added, removed, or changed.

## [3.1.0] — 2026-09-16

Additive: a `responseType` for endpoints that answer with no body, and a
diagnostic warning for the empty-body gap it closes. No existing behaviour
changes; see [MIGRATION.md](./MIGRATION.md#upgrading-to-310).

### Added

- **`responseType: 'none'`** — declares that an endpoint returns no body on
  success. `data` is `undefined`, no body is read, and any body a successful
  (2xx) response sends anyway is discarded (its stream is cancelled, so a
  keep-alive connection is released). This is the accurate declaration for a
  `204` endpoint, most commonly a `DELETE`. Declare `TResponse` as
  `undefined` alongside it — but this is a convention, not a compile-time
  guarantee: `new Request<P, User>({ responseType: 'none' })` compiles
  clean, since TypeScript cannot infer a literal `responseType` on the
  current non-generic constructor to enforce the pairing.
  Compile-time enforcement is not shipped; 4.0.0 did not add it either, since
  a generic factory would be purely additive and needs no major-version gate.
  A non-2xx response is unaffected: its body is
  still read and parsed as JSON for `error.body`, since `'none'` describes
  the success shape only and an error body remains diagnostic. See
  [MIGRATION.md](./MIGRATION.md#upgrading-to-310).
- **A one-time warning when a `'json'` request receives an empty body.** The
  call still resolves as a success with `data: null`, unchanged from every
  prior release — only a `console.warn` is new, fired once per request name
  per `createApi` instance, naming the request and pointing at
  `responseType: 'none'` as the fix. This is transitional: 4.0.0 turns the
  same case into a `kind: 'parse'` error, and declaring `'none'` now makes
  that upgrade a no-op.

### Internal

- **Test coverage added for the shared-signal re-merge under `share: true`
  combined with signal-replacing middleware.** The behaviour — a middleware
  that installs its own `ctx.request.signal` still has that signal re-merged
  with the share refcount controller — shipped in 3.0.0; this release adds
  the test that pins it, not a behaviour change.

## [3.0.0] — 2026-09-16

Tightens contracts the types always implied but never enforced — a
discriminated `Result`, non-interchangeable `Request` generics, a required
`ApiError.kind` — plus corrected error classification for parse failures and
aborts, and preserved GraphQL partial data. Nine breaking changes; see
[MIGRATION.md](./MIGRATION.md#upgrading-to-300) for upgrade instructions and
worked before/after examples for every one of them.

### Added

- **`ApiError.partialData`** — GraphQL partial-success data (a nullable field
  errored while the rest of the query resolved) is preserved instead of
  discarded. It lives on `error.partialData`, not `Result.data`, so the
  `Result` union's narrowing (see Changed) stays intact: a non-null `error`
  means `data` is null, and a null `error` means the call succeeded (see
  MIGRATION.md's empty-body caveat for the one case where `data` is null
  too).
- **`SuccessResult<T>` and `ErrorResult<T>`** exported as types — the two
  branches of the `Result<T>` union.

### Changed

- **BREAKING: `Result<T>` is now a discriminated union**,
  `SuccessResult<TResponse> | ErrorResult<TResponse>`, not an interface with
  independently-nullable fields. `if (error) return` now narrows `data` to
  `TResponse` — `data` was never actually narrowed before, so the README's own
  headline example (`console.log(data.name)` with no assertion, right after
  checking `error`) has **not** compiled since 2.0.0 without a `data!`
  assertion or a redundant null check at every call site. Middleware that
  synthesises a success `Result` must supply a non-null `Response`. See
  [MIGRATION.md](./MIGRATION.md#upgrading-to-300).
- **BREAKING: `Request<TParams, TResponse>` generics are no longer
  interchangeable.** Phantom fields make the class's own generics
  load-bearing, so `Request<{ id }, User>` no longer silently accepts a
  `Request<{ slug }, Post>` wherever one is expected. Code relying on the old
  (always-incorrect) assignability now fails to compile. See
  [MIGRATION.md](./MIGRATION.md#upgrading-to-300).
- **BREAKING: `ApiError.kind` is required, and `ApiErrorKind` gained
  `'middleware'`.** Every construction site inside the library already set
  it; this tightens the type to match. Custom middleware constructing an
  `ApiError` must now supply `kind`, and an exhaustive `switch (error.kind)`
  needs a new arm. See [MIGRATION.md](./MIGRATION.md#upgrading-to-300).
- **BREAKING: A 2xx response with an unparseable body now reports the real
  `status`, a non-null `response`, and `kind: 'parse'`** — previously
  `status: 0`, `response: null`, `kind: 'network'`, indistinguishable from
  being offline. Non-2xx responses are unaffected: `!response.ok` is checked
  before the body is parsed, so a 5xx with an unparseable body still reports
  `kind: 'http'`, and `retryMiddleware`'s default 5xx retry behaviour has not
  changed. See [MIGRATION.md](./MIGRATION.md#upgrading-to-300).
- **BREAKING: A throwing middleware now returns a `Result` with
  `kind: 'middleware'` instead of rejecting.** `composeMiddleware` has no
  guard against a middleware throwing, so this broke the library's
  "never throws" contract on the one path most likely to have a bug — your
  own middleware. A `try`/`catch` placed around an API call to catch this can
  be deleted. See [MIGRATION.md](./MIGRATION.md#upgrading-to-300).
- **BREAKING: `onError` no longer fires for `error.kind === 'abort'`.** A
  cancellation the library caused deliberately — your own `AbortSignal`
  firing, or a `dedupe` supersede — is no longer reported as an error;
  `'timeout'` still fires, since a missed deadline is a genuine failure.
  Hand-rolled `AbortError` filtering in an `onError` handler can be deleted.
  See [MIGRATION.md](./MIGRATION.md#upgrading-to-300).
- **BREAKING: Aborts are classified by signal provenance, not by the thrown
  reason's name.** A caller's custom abort reason
  (`controller.abort(new Error(...))`, or a string) is now `kind: 'abort'`
  instead of `'network'`, and so is silent instead of reported. A middleware
  propagating the library's own abort reason — verbatim, or wrapped one level
  as `.cause` (the shape `node:timers/promises` and most abortable helpers
  produce) — is now `'abort'`/`'timeout'` and silent, instead of
  `'middleware'` and reported. A middleware throwing its own, unrelated
  `AbortError`-named failure now correctly reports as `'middleware'`, instead
  of being silently swallowed as `'abort'`. See
  [MIGRATION.md](./MIGRATION.md#upgrading-to-300).
- **BREAKING: Cancelling during the response body download — for both 2xx
  and non-2xx responses — is now classified as the cancellation**
  (`kind: 'abort'`/`'timeout'`, `status: 0`, `response: null`), not by
  whichever HTTP stage it happened to interrupt (previously `kind: 'parse'`/
  `status: 200` for a 2xx, or `kind: 'http'`/the real status/`body: null` for
  a non-2xx — both reported). `retryMiddleware`'s default `retryOn` (and any
  custom `status >= 500` predicate) no longer retries a cancellation caught
  in this window, since `status` is now `0` — strictly correct, but
  observably fewer requests. See
  [MIGRATION.md](./MIGRATION.md#upgrading-to-300).

### Fixed

- **Abort/timeout classification no longer hangs or crashes on a hostile
  abort reason.** A caller-supplied `signal.reason` (or a value a middleware
  throws) is arbitrary — a revoked `Proxy`, a reactive-framework wrapper, or
  a class with a lazy `get name()`/`get cause()` can throw on property
  access. Reading `.name` (to detect `AbortError`/`TimeoutError`) or `.cause`
  (to detect a wrapped propagated reason) is now guarded; a throwing getter
  is treated as "doesn't match" instead of escaping the last-resort handler
  that exists specifically to keep the library's "never throws" contract
  intact. Previously this could leave a `share: true` caller's promise
  permanently pending, or reject an unshared call outright.
- **A shared (`share: true`) request whose signal a middleware replaces is
  still cancelled when every sharer gives up.** A middleware that installs
  its own `ctx.request.signal` (a deadline, a circuit breaker) used to drop
  the shared refcounted signal entirely — every sharer releasing no longer
  aborted the real request, so the socket stayed open with nobody waiting on
  it, and with `retryMiddleware` it kept retrying in the background after
  every caller had already resolved. The shared signal is now re-merged in
  whenever a middleware replaces it, the same way dedupe's registration
  already had to.
- **`result.retry()` no longer rejects when called with an unexpected call
  shape.** `retry` is handed out directly as a plain function, so
  `arr.map(result.retry)` (which passes the array index as a second
  argument) or `result.retry(undefined, 0)` threw a `TypeError` out of the
  one path that must always produce a `Result`. All call shapes now return a
  `Result`.
- **A shared (`share: true`) call no longer re-reports a give-up that lands
  after the operation has already settled.** The realistic trigger is a
  consumer's `onError` handler reacting to a shared failure by aborting
  another of its own still-outstanding callers with a hand-crafted
  `TimeoutError`-shaped reason (`ac.abort(new DOMException('t',
  'TimeoutError'))`) — to give up on the rest of a batch, say. That caller's
  own give-up listener was technically still armed even though the operation
  already had its `Result`, and would otherwise report a second, misleading
  failure for an operation that already reported once. (A plain
  `AbortError`-shaped give-up doesn't need this fix to avoid a double report —
  `onError` never fires for `error.kind === 'abort'` at all — so the fix
  matters specifically for a give-up whose reason survives that filter.)

## [2.2.1] — 2026-09-14

Five fixes closing findings that were identified and deliberately parked
during 2.2.0's final review (see "Known, recorded, not fixed" in that
release's notes). No public API change.

### Fixed

- **`cacheMiddleware` no longer skips caching string-param endpoints — a
  behavioural regression introduced by 2.2.0.** The special-body guard added
  that release (for the pre-existing `FormData`/`Blob`/`ArrayBuffer`/
  `URLSearchParams` cache-key collapse) reused `isSpecialBody`, which also
  excludes a raw `string`. But `stableStringify` keys a string correctly —
  unlike those four object types, which all collapse to the literal `"{}"` —
  so excluding it was never necessary and silently stopped caching any
  string-param endpoint. **If your string-param endpoints stopped being
  cached after upgrading to 2.2.0, this restores it.** A new predicate,
  `isOpaqueParams`, narrows the guard to the object types whose own
  enumerable keys don't distinguish two different instances, and is used by
  both `cacheMiddleware` and `share`'s coalescing gate; a string-param
  endpoint under `share: true` is now soundly coalesced too. `isSpecialBody`
  itself is unchanged and still used for body serialization, where a raw
  string legitimately needs the same treatment. **`isOpaqueParams` also now
  recognises `Date`, `Map`, and `Set`** (in addition to `FormData`, `Blob`,
  `ArrayBuffer`, `URLSearchParams`) — the identical collapse-to-`"{}"` shape,
  closed as one class rather than left as a known gap for three of the seven.
  A `Date`/`Map`/`Set`-param endpoint is now correctly excluded from caching
  and coalescing instead of risking one caller's response being served to
  another's different payload.
- **A shared call under `share: true` no longer reports to `onError` more (or
  fewer) times than the identical non-shared call would.** A sharer that
  gives up reports its own failure directly — correct when it isn't the last
  reference, since the shared request keeps running and nothing else would
  ever report that give-up. But when it *is* the last reference, releasing
  also aborts the shared request, and the shared operation *usually* then
  reports that same failure again through its own, normal post-execution
  hook — doubling it. `ShareTracker.release()` now reports whether its
  release was the one that aborted the shared request, and the per-caller
  path reports only when it was not — **except** when the shared operation's
  own hook would never report at all: if the shared middleware chain rejects
  instead of resolving (a middleware that throws on abort — a token-fetching
  auth middleware is the realistic case), or short-circuits to a *success*
  regardless of the abort (a `cacheMiddleware` hit, which ignores the
  signal). Both used to mean the cancellation vanished from `onError`
  entirely — worse than the duplicate this fix removes — so the last-release
  path now watches what the shared operation actually does and reports
  itself whenever the delegate didn't (and won't). A related "cross-kind"
  duplicate — a caller that already gave up still had a live rejection
  handler on the shared promise, which built and reported a *second*,
  differently-kinded failure when the shared operation later rejected, even
  though the Result it built was discarded — is fixed the same way: a caller
  that has already finished no longer reports again.
- **`timeout: 0.5` (or any sub-millisecond value) no longer silently means "no
  timeout".** `Math.floor` flooring a positive-but-fractional deadline to `0`
  failed the "must be positive" check and left the request unbounded — the
  opposite of the caller's intent. A resolved deadline greater than zero is
  now clamped up to a 1ms minimum instead of down to nothing; `0`, negative,
  `NaN`, and omitted still all mean "no timeout".
- **`retryMiddleware`'s `maxDelay: NaN` no longer collapses backoff to a tight
  retry burst.** `Math.min(computed, maxDelay)` is `NaN` whenever `maxDelay`
  is, and the existing backstop then clamped that `NaN` down to `0` — turning
  the whole point of a backoff policy (bounding retries, not eliminating the
  delay) inside out. `maxDelay` is now validated where it's resolved and
  falls back to its default (`30_000`) when it is specifically `NaN`, before
  it ever reaches the arithmetic; `baseDelay` gets the identical treatment,
  for the identical reason (it poisons the same computation the same way).
  **`maxDelay: Infinity` (and `baseDelay: Infinity`) are accepted, not
  redirected to the default** — `Infinity` is the documented "no cap" idiom
  (`Math.min(computed, Infinity)` is always `computed`), so only `NaN` is
  guarded against, not "not finite" generally.

## [2.2.0] — 2026-09-13

Four new capabilities — a whole-operation `timeout`, a real retry backoff
policy, request coalescing via `share`, and a framework-agnostic testing entry
point — plus an `ApiError.kind` discriminator. Additive for typical consumers,
with two behavioural changes existing callers will notice, called out under
Changed.

### Added

- **`timeout`** on `RequestConfig`, `CallOptions`, and `OperationConfig` — a
  whole-operation deadline, not a per-attempt budget. One signal covers the
  entire middleware chain, including every retry and its backoff delay, so
  `timeout: 5000` combined with `retryMiddleware(3)` still means "an answer
  within 5 seconds" for the call as a whole. This deliberately differs from
  axios, XHR and `got`, which apply a timeout per attempt; the README shows the
  per-attempt recipe (a signal-replacing middleware placed inside the retry
  middleware) for readers who want that instead. `result.retry()` always
  starts a fresh budget. A timeout produces `status: 0`, `kind: 'timeout'`.
  Non-positive or omitted disables it.
- **A real retry backoff policy.** `retryMiddleware` now accepts
  `number | RetryOptions`: `max`, `delay` (`'exponential' | 'linear'` or a
  custom function), `baseDelay`, `maxDelay`, `jitter` (full jitter, default
  on), `respectRetryAfter` (honours a `Retry-After` response header, default
  on), `retryOn` (default: retry 5xx only — 429 and network errors are
  opt-in), and an observational `onRetry` hook. `retryMiddleware(3)` keeps
  working exactly as before, as shorthand for `{ max: 3 }`.
- **`share: true`** on `RequestConfig` — coalesces identical concurrent calls
  onto a single in-flight request. Sibling of `dedupe`, with the opposite
  intent: dedupe cancels the older call, share joins the existing one. Setting
  both on the same `Request` throws at `createApi(...)` time. A per-call
  `signal` or `timeout` bounds only that caller, via a refcount, and never the
  shared request itself; a per-call `headers` or `middleware`, or params that
  are a special body type (`FormData`, `Blob`, `ArrayBuffer`,
  `URLSearchParams`, a raw `string`), always get their own unshared request.
- **`@iremlopsum/apify/testing`** — a new, framework-agnostic entry point with
  no test-runner dependency: `mockFetch` (a route-matching `fetch` stub keyed
  by `"METHOD /path"`, with `:token` capture, call recording, and response
  sequencing), `jsonResponse`, `successResult`, and `errorResult`.
- **`ApiError.kind`** — an optional discriminator:
  `'http' | 'network' | 'abort' | 'timeout' | 'parse'`. Branch on this instead
  of `status` to tell a timeout, a cancellation, and a genuine network failure
  apart — all three carry `status: 0`. `'parse'` is reserved for a future
  release and is not produced by this one.

### Fixed

- **A non-integer or oversized `timeout` no longer breaks the request.**
  `AbortSignal.timeout()` accepts only an integer in `[0, 2^31 - 1]`, so a
  perfectly ordinary `budget / 3` or `Number(process.env.TIMEOUT)` threw a
  `RangeError` during setup — the request was never sent, and the caller got a
  `kind: 'network'` Result indistinguishable from being offline. Values are now
  rounded down to whole milliseconds and clamped to the timer ceiling; `NaN`
  and non-positive values still mean "no timeout". Applies to `createGraphQL`
  too, which shares the helper.
- **`share: true` returns a `Result` from every exit.** The coalescing block
  ran outside the request pipeline's `try`/`catch`, so a throw in it escaped as
  a rejection; and a rejection from the shared operation was handed back *as
  if it were a `Result`*, leaving `data` and `error` both `undefined` so
  `if (error)` was false and the call looked like a success with no data. Both
  now produce a proper network-error `Result`.
- **A throwing `onError` no longer rejects the caller.** `onError` fires after
  the `Result` is in hand, so a misconfigured error reporter — or a logger
  reaching for `error.response.status` where `response` is `null` — rejected a
  promise that already held a perfectly good `Result`. It is now guarded on
  both `createApi` and `createGraphQL`, matching the retry policy's `retryOn`,
  `onRetry` and custom `delay` callbacks.
- **Under `share`, `RequestConfig.timeout` now bounds the shared request.** It
  was applied per-caller, from each caller's join time, so a steady arrival of
  joiners could hold one socket open indefinitely against the configured
  deadline. The operation's deadline now bounds the one real request for
  everyone, measured from when that request started; `CallOptions.timeout`
  still bounds only the caller that passed it, which means a per-call
  `timeout: 0` cannot lift the operation's own deadline.
- **A sharer's own timeout or abort now reaches `onError`**, as the identical
  non-shared call always did.
- **`headers: {}` or `middleware: []` no longer disables coalescing.** The gate
  tested truthiness rather than emptiness.
- **`cacheMiddleware` no longer collapses special-body params to one key.**
  `FormData`, `Blob`, `ArrayBuffer` and `URLSearchParams` all stringify to
  `"{}"` for keying purposes, so two different uploads through one cache served
  each other's responses. Such calls are now neither cached nor served from
  cache — the same stance `share` takes. Pre-existing (not new in 2.2.0), fixed
  here because this release introduces the guard for the identical bug under
  `share`.
- **A custom retry `delay` curve returning `NaN` or a negative no longer
  reaches `setTimeout`**, where both mean "retry immediately" and turn a
  backoff policy into a tight loop. A non-finite result falls back to the
  exponential default; a negative is clamped to zero.
- **`mockFetch` rejects a route key with no method** (`'/users'`) at
  construction, instead of registering a route that can never match.

### Changed

- **Retries now back off instead of firing instantly.** Before this release,
  `retryMiddleware(3)` made all four attempts in the same tick, with no delay
  between them. It now waits out a real backoff (exponential by default, with
  full jitter) between attempts, honouring a `Retry-After` response header
  when the server sends one. Tests or timing assumptions that depended on the
  old zero-delay retries will need `baseDelay: 0` (and `jitter: false`, and
  possibly fake timers) to stay fast and deterministic.
- **Abort reasons now propagate through `dedupe`.** This is worth reading even
  if you never touch the new `kind` field: `error.body` — the native
  `Error`/`DOMException` the library has always put there for a network
  error or abort — and its `.name` are a **pre-2.2.0 surface** that existing
  consumers can already be reading. Previously, a `dedupe: true` request's
  merged signal always aborted with a generic, reason-less `AbortError`,
  discarding whatever reason the external signal actually carried (a
  `TimeoutError` from a timeout-setting middleware, or a custom reason passed
  to your own `AbortController.abort(reason)`). The merged signal now
  preserves that original reason, so code reading `error.body.name` under
  `dedupe: true` combined with a signal-setting middleware can see a different
  value after upgrading — independent of whether it adopts `kind` at all.

## [2.1.0] — 2026-09-13

Six audit fixes plus a package-size reduction. Non-breaking for consumers, with
one exception called out under Removed: the supported Node floor moves to 20.

### Added

- `ctx.request.signal` on `MiddlewareContext` — middleware can now read the
  `AbortSignal` handed to `fetch`, or replace it to impose its own cancellation
  policy. A timeout middleware is four lines; see the README. Under
  `dedupe: true` a replacement is merged into the dedupe signal rather than
  discarded, so the request is cancelled by whichever fires first.
- `engines: { node: ">=20" }` in `package.json`, so the support floor is visible
  to package managers rather than only to README readers.
- CI workflow — typecheck, unit tests, integration tests and build on push and
  pull request, across Node 20, 22 and 24. Runs with a read-only token and
  cancels superseded runs for the same ref.

### Fixed

- **Dedupe no longer cancels the wrong request.** `clear()` deletes the map
  entry only when it still owns it; previously a superseded request settling
  late deleted the entry belonging to whichever newer request replaced it,
  silently disabling dedupe from the second cancellation onward.
- **A cache hit no longer aborts a live request.** Dedupe registration moved
  inside the core fetch, so a middleware that short-circuits above it never
  registers — and so never cancels a request that is genuinely in flight.
- **An older request's retry no longer aborts a newer call.** Registration
  happens once per call rather than once per attempt, which keeps
  `retryMiddleware` composed with `dedupe: true` from inverting dedupe's
  newest-wins contract.
- **A missing path param is now an error, not a malformed request.** An
  unresolved `:token` used to ship literally in the URL *and* duplicate its
  value as a query param. It now surfaces as a network-error `Result` naming
  the offending token.
- **Repeated path tokens substitute.** `/orgs/:id/members/:id` fills both
  occurrences; previously only the first was replaced.
- **`baseUrl` and `path` join with exactly one slash.** A trailing slash on
  `baseUrl` — the shape `process.env.API_URL` usually has — produced `//`,
  which some servers 404 on and which can trigger a cross-origin redirect that
  drops the `Authorization` header. The synchronous error path reports the same
  normalised URL.
- Unresolved-token detection no longer uses a regex lookbehind. An unsupported
  regex literal is a parse-time `SyntaxError` that takes down the whole module,
  which is the wrong failure mode for a library that advertises being
  runtime-agnostic.

### Changed

- **Package size roughly halved** — 241 kB → 113 kB unpacked, 65 kB → 32 kB
  packed. JS and declaration emit are split into two `tsc` passes, so comments
  are stripped from the shipped `.js` while JSDoc survives intact in the `.d.ts`
  and editor hovers are unaffected. Broken source maps — they referenced
  `../src/*.ts`, which is not published — are no longer emitted. Runtime cost is
  unchanged: about 2 kB gzipped for a REST-only import.
- `sideEffects: false` declared, so webpack and Rollup tree-shake as
  aggressively as esbuild already did.
- `build` cleans `dist/` first. Without it, building over a `dist/` from an
  earlier version would publish stale source maps and orphaned modules.
- `MiddlewareContext['request'].signal` is optional (`signal?: AbortSignal`), so
  consumers constructing a context by hand to unit-test their own middleware are
  not forced to supply it.

### Removed

- **Node 18 support.** The package now requires Node 20 or newer. Node 18 went
  end-of-life in April 2025; CI tests 20, 22 and 24.
- Dead `eslint-disable` comments for a linter that is not installed.

## [2.0.0] — 2026-05-09

### Added

#### GraphQL client

- New `createGraphQL` factory with flat and split APIs — mirrors REST `createApi` DX with the same middleware pipeline, `onError`, `retry()`, and dedupe support
- `Operation<TVariables, TData>` class for typed GraphQL operations — parallel to `Request` for REST
- `gql` template-literal tag for syntax highlighting and no-op passthrough
- `GraphQLError` type, `GraphQLResponse<T>` wrapper, and full GraphQL types in `types.ts`
- All GraphQL exports (`createGraphQL`, `Operation`, `gql`) available from the core entry point (`.`)

#### Cache middleware

- New `cacheMiddleware` built-in — response caching with configurable TTL, LRU/LFU eviction, `clear()`, and optional debug logging
- `CacheStore` utility with `stableStringify` for deterministic cache-key generation; handles key escaping and `null`/`undefined` distinction correctly
- `CacheMiddleware` type exported from `./middleware` entry point
- Documented in README under Built-in Middleware

### Changed

- `mergeHeaders` extracted to a shared utility (`src/utils/headers.ts`) — used by both REST and GraphQL pipelines
- README substantially expanded: new introduction, full table of contents, GraphQL client section, cache middleware section; clarified that GraphQL shares all REST DX features

### Fixed

- `stableStringify` key escaping and `null`/`undefined` handling corrected
- `Operation` type strengthened with phantom generics to preserve `TVariables`/`TData` through inference
- `GraphQLError` type used consistently for the `errors` array; `SplitClient` uses proper `{}` constraint
- `CacheMiddleware` type export was missing — added
- Spurious `eslint-disable` comment removed from `headers.ts`
- Final review issues addressed across GraphQL implementation

### Tests

- Integration test suite added (`tests/integration/`) — exercises the full library against a real `node:http` server with no mocked network:
  - REST core: success, error, network error, path params, query strings, body serialization, response types
  - REST middleware: `logMiddleware`, `retryMiddleware`, `skipMiddleware`, `onError`, `retry()`, dedupe
  - GraphQL: flat and split clients, error responses, middleware, real HTTP round-trip assertions via `callCounts`
- `vitest.integration.ts` config and `@types/node@^22` dependency added
- `tests/integration/server.ts` exports `startServer()` returning `{ baseUrl, callCounts, close() }` for precise per-request assertion

### Internal

- `@types/node` pinned to `^22` to match the Node 22 runtime target

## [1.0.0] — 2026-04-01

Initial release of the rewritten client. Reconstructed from the release commit
(`e996cf3`), which predates per-feature changelog entries.

### Added

- `createApi` — factory turning a record of `Request` definitions into a typed,
  callable API object, with per-call options for middleware, headers and signals
- `Request` — typed endpoint definition carrying method, path template,
  middleware, headers, response type and body-serialisation strategy
- `Result<T>` — `{ data, error, response, retry }` returned by every call; the
  library never throws
- `ApiError` — structured error with status, body, headers and request metadata.
  Deliberately not an `Error` subclass
- Middleware onion (`composeMiddleware`) with three layers — global,
  per-request, per-call — plus `skipMiddleware` for per-call opt-out
- Built-in `retryMiddleware` (5xx only) and `logMiddleware`, on the
  `./middleware` entry point
- Request deduplication (`dedupe: true`), auto-cancelling a previous in-flight
  call to the same endpoint
- Path parameter substitution and query-string building
- Body serialisation for JSON, `FormData`, `URLSearchParams`, `Blob`,
  `ArrayBuffer` and strings
- Response parsing as `json`, `text`, `blob`, `arrayBuffer` or `formData`

[5.6.0]: https://github.com/iremlopsum/liaise/compare/v5.5.0...v5.6.0
[5.5.0]: https://github.com/iremlopsum/liaise/compare/v5.4.0...v5.5.0
[5.4.0]: https://github.com/iremlopsum/liaise/compare/v5.3.1...v5.4.0
[5.3.1]: https://github.com/iremlopsum/liaise/compare/v5.3.0...v5.3.1
[5.3.0]: https://github.com/iremlopsum/liaise/compare/v5.2.1...v5.3.0
[5.2.1]: https://github.com/iremlopsum/liaise/compare/v5.2.0...v5.2.1
[5.2.0]: https://github.com/iremlopsum/liaise/compare/v5.1.2...v5.2.0
[5.1.2]: https://github.com/iremlopsum/liaise/compare/v5.1.1...v5.1.2
[5.1.1]: https://github.com/iremlopsum/liaise/compare/v5.1.0...v5.1.1
[5.1.0]: https://github.com/iremlopsum/liaise/compare/v5.0.3...v5.1.0
[5.0.3]: https://github.com/iremlopsum/liaise/compare/v5.0.2...v5.0.3
[5.0.2]: https://github.com/iremlopsum/liaise/compare/v5.0.1...v5.0.2
[5.0.1]: https://github.com/iremlopsum/liaise/compare/v5.0.0...v5.0.1
[5.0.0]: https://github.com/iremlopsum/liaise/compare/v4.4.3...v5.0.0
[4.4.3]: https://github.com/iremlopsum/liaise/compare/v4.4.2...v4.4.3
[4.4.2]: https://github.com/iremlopsum/liaise/compare/v4.4.1...v4.4.2
[4.4.1]: https://github.com/iremlopsum/liaise/compare/v4.4.0...v4.4.1
[4.4.0]: https://github.com/iremlopsum/liaise/compare/v4.3.0...v4.4.0
[4.3.0]: https://github.com/iremlopsum/liaise/compare/v4.2.1...v4.3.0
[4.2.1]: https://github.com/iremlopsum/liaise/compare/v4.2.0...v4.2.1
[4.2.0]: https://github.com/iremlopsum/liaise/compare/v4.1.1...v4.2.0
[4.1.1]: https://github.com/iremlopsum/liaise/compare/v4.1.0...v4.1.1
[4.1.0]: https://github.com/iremlopsum/liaise/compare/v4.0.2...v4.1.0
[4.0.2]: https://github.com/iremlopsum/liaise/compare/v4.0.1...v4.0.2
[4.0.1]: https://github.com/iremlopsum/liaise/compare/v4.0.0...v4.0.1
[4.0.0]: https://github.com/iremlopsum/liaise/compare/v3.1.0...v4.0.0
[3.1.0]: https://github.com/iremlopsum/liaise/compare/v3.0.0...v3.1.0
[3.0.0]: https://github.com/iremlopsum/liaise/compare/v2.2.1...v3.0.0
[2.2.1]: https://github.com/iremlopsum/liaise/compare/v2.2.0...v2.2.1
[2.2.0]: https://github.com/iremlopsum/liaise/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/iremlopsum/liaise/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/iremlopsum/liaise/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/iremlopsum/liaise/releases/tag/v1.0.0
