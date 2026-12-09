// Measures what liaise costs a consumer: each entry bundled the way an app
// would (minified ESM, ES2020, tree-shaken), then gzip -9 and brotli.
// Before 5.0.1 the README's numbers were set once by hand and went stale for
// fifteen releases; CI now runs this and fails when a budget is exceeded.
// Run after `npm run build` (it measures dist/).
import { build } from 'esbuild'
import { gzipSync, brotliCompressSync } from 'node:zlib'

const entries = {
  'REST only': `import { createApi, Request, defineRequest } from './dist/index.js'; console.log(createApi, Request, defineRequest)`,
  'GraphQL only': `import { createGraphQL, Operation, gql } from './dist/index.js'; console.log(createGraphQL, Operation, gql)`,
  'core + polling': `import { createApi, defineRequest, poll, pollUntil } from './dist/index.js'; console.log(createApi, defineRequest, poll, pollUntil)`,
  'core + pager': `import { createApi, defineRequest, createPager } from './dist/index.js'; console.log(createApi, defineRequest, createPager)`,
  'core entry': `export * from './dist/index.js'`,
  'core + middleware': `export * from './dist/index.js'; export * from './dist/built-in-middleware.js'`,
  'core + testing': `export * from './dist/index.js'; export * from './dist/testing.js'`,
  'server entry': `export * from './dist/server.js'`,
  'core + server': `export * from './dist/index.js'; export * from './dist/server.js'`,
}

// Gzip budgets in bytes, about 5-10% above the measured value. Raising one is a
// deliberate edit in the same PR as the growth.
// 5.1.0 raised all three: sharing on what is sent moved into core (GraphQL share,
// the wire-key, per-caller pipelines) and the logger moved into core (the `log`
// option on both clients; logMiddleware now shares it).
// Polling raised the last two and added its own row: poll and pollUntil, with the
// stableKey and Retry-After helpers they bring into core (core entry 7782 → 10276 B,
// core + middleware 9443 → 11269 B, core + polling 8850 B). REST only is unchanged.
// 5.3.0 raised REST only, core entry and core + middleware: withHeaders' copy state
// and the endpoint loop as a function (build / buildSide) are in every client, used or not
// (measured at 5.3.0: REST only 6966 → 7125 B, core + polling 9415 → 9612 B, core entry
// 10887 → 11544 B, core + middleware 12239 → 12879 B; core + polling stays within its budget).
// 5.4.0 added createPager (numbered, cursor and list pagers with a subscribable state) to the
// core entry, with its own row. It is tree-shaken out of everything that doesn't import it
// (REST only 7153 B and core + polling 9650 B are unchanged), and costs 10089 - 7153 = 2936 B
// over a REST client. Raised: core entry 11677 → 14007 B (budget 12100 → 14900), core +
// middleware 13011 → 15366 B (13500 → 16300). core + pager is new, at 10089 B.
// 5.5.0 (piece 1, query or mutation): error.request.name on both clients, poll's recorder
// keeping the name and operation type, and the flat client's document reader in the core
// entry, retry and cache skipping mutations, and the per-type GraphQL timeout (measured:
// REST only 7153 → 7208 B, core + polling 9650 → 9743 B, core + pager 10089 → 10141 B,
// core entry 14007 → 14586 B, core + middleware 15366 → 16023 B). Raised: core + polling
// 9740 → 10250.
// 5.5.0 (piece 2, cache refresh and frozen hits): the composer's stand-in lookup in every
// client, and the cache's refresh stand-in, tickets and deepFreeze in the middleware entry
// (measured: REST only 7208 → 7257 B, core + polling 9743 → 9789 B, core + pager 10141 →
// 10193 B, core entry 14586 → 14639 B, core + middleware 16023 → 16314 B). Raised: core +
// middleware 16300 → 17100.
// 5.5.0 (piece 3, errorResult for every kind) added the core + testing row. It is informational:
// liaise/testing is imported only by tests, so it never reaches an app's production bundle, but
// every entry gets a row (rule E-4 of the server track). The piece added 295 B to it (measured:
// 15602 → 15897 B); every other row is unchanged (REST only 7261 B, core entry 14667 B, the same
// on main).
// 5.5.0 (piece 5) added the GraphQL only row, the counterpart of REST only for an app that imports
// just createGraphQL (measured: 5520 B, budget 5900). Every other row is unchanged.
// 5.5.0 (piece 6, dedupe by key): the key function's lane in both clients (measured: REST only
// 7261 → 7301 B, core + polling 9803 → 9845 B, core + pager 10211 → 10251 B, core entry 14667 →
// 14742 B, core + middleware 16335 → 16402 B, core + testing 15897 → 15967 B, GraphQL only 5520 → 5560 B).
// No budget raised.
// 5.5.0 (piece 7, poll params that change): the params function and the last success in
// poll.ts (measured on top of piece 6: core + polling 9845 → 9949 B, core entry 14742 → 14849 B,
// core + middleware 16402 → 16500 B, core + testing 15967 → 16069 B). REST only, GraphQL only and
// core + pager are unchanged. No budget raised.
// 5.5.0 (piece 8, queueMiddleware) adds 197 B to the middleware entry (measured on top of piece 7:
// core + middleware 16500 → 16697 B). Every other row is unchanged. No budget raised.
// Server track Phase 1 (declared errors, #37): the code check in REST's error branch, the text
// read for non-JSON endpoints, and ApiError's code/payload (measured: REST only 7301 → 7498 B,
// GraphQL only 5560 → 5591 B, core + polling 9949 → 10131 B, core + pager 10251 → 10425 B, core
// entry 14849 → 15094 B, core + middleware 16697 → 16943 B, core + testing 16069 → 16349 B).
// ParamsOf is types only. Raised: core entry 14900 → 15800.
// liaise/server, task 1 (the token grammar hoisted to PATH_TOKEN in path-params.ts, shared
// with the server's route matcher): the named constant costs a few bytes in every client (measured:
// REST only 7498 → 7507 B, core + polling 10131 → 10140 B, core + pager 10425 → 10434 B, core entry
// 15094 → 15102 B, core + middleware 16943 → 16954 B, core + testing 16349 → 16354 B).
// route-match.ts is server-only and in no row. No budget raised.
// liaise/server, task 3: the entry and readInput. So far the entry exports only types, so
// `server entry` measures 20 B (an empty module) and `core + server` equals the core entry,
// 15102 B; readInput is internal and joins a row once a later task exports something that uses it.
// Both rows are new: budgets 100 B (a tripwire above the empty module) and 16300 B (core entry
// plus ~8%). REST only (7507 B) and core entry (15102 B) are unchanged.
// liaise/server, task 5: implement() is the entry's first runtime export, and it brings the route
// matcher's compiler (measured: server entry 20 → 596 B, core + server 15102 → 15506 B). Budgets
// set ~8% over: server entry 100 → 650, core + server 16300 → 16750. REST only and core entry
// are unchanged.
// liaise/server, task 6: mount() brings the matcher, readInput and toResponse into the entry
// (measured: server entry 596 → 3006 B, core + server 15506 → 17585 B). Budgets set ~8% over:
// server entry 650 → 3250, core + server 16750 → 19000. REST only and core entry are unchanged.
// liaise/server, task 7: fetchFrom in liaise/testing (measured: core + testing 16354 → 16444 B). Under
// its budget, so none raised; every other row is unchanged (REST only 7507 B, core entry 15102 B).
// liaise/server, final review fixes: the fixed-query tie-break, fixedQuery and a non-global token
// regex in the matcher, the input's fixed-pair filter and the noRoute code (measured: server entry
// 3006 → 3135 B, core + server 17585 → 17721 B). Within budget, so none raised; REST only and core
// entry are unchanged.
const budgets = { 'REST only': 7700, 'GraphQL only': 5900, 'core + polling': 10250, 'core + pager': 10700, 'core entry': 15800, 'core + middleware': 17100, 'core + testing': 16700, 'server entry': 3250, 'core + server': 19000 }

let failed = false
for (const [name, contents] of Object.entries(entries)) {
  const out = await build({
    stdin: { contents, resolveDir: process.cwd(), loader: 'js' },
    bundle: true, minify: true, format: 'esm', target: 'es2020', write: false, platform: 'neutral',
  })
  const code = out.outputFiles[0].contents
  const gz = gzipSync(code, { level: 9 }).length
  const br = brotliCompressSync(code).length
  const over = budgets[name] > 0 && gz > budgets[name]
  if (over) failed = true
  console.log(`${name.padEnd(18)} ${gz} B  ${(gz / 1024).toFixed(1)} kB gzip  ${(br / 1024).toFixed(1)} kB brotli${over ? `  OVER BUDGET (${budgets[name]} B)` : ''}`)
}
if (failed) process.exit(1)
