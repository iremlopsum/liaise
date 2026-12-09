import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const script = join(__dirname, '..', 'scripts', 'check-doc-types.mjs')
let dir: string
const fence = (code: string, before = '') => `${before}\n\`\`\`ts\n${code}\n\`\`\`\n`
const execFileAsync = promisify(execFile)
// Awaited, never execFileSync: a blocked worker can't hear vitest's answer to its progress calls,
// and once this file has blocked for 60 s the run fails with "Timeout calling onTaskUpdate"
// although every test passed (PR #48, Node 20: the file took 40 to 53 s on earlier runs).
async function exec(args: string[]) {
  try {
    return { code: 0, out: (await execFileAsync('node', [script, ...args], { encoding: 'utf8' })).stdout }
  } catch (e: any) { return { code: e.code as number, out: String(e.stdout) + String(e.stderr) } }
}
function run(files: Record<string, string>) {
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text) }
  return exec(['--root', join(__dirname, '..'), '--src', ...Object.keys(files).map(f => join(dir, f))])
}
// Runs the script with an intro module exporting FILES (name → code), checked as one project.
function runIntro(files: Record<string, string>) {
  const module = join(dir, 'files.ts')
  writeFileSync(module, `export const FILES: Record<string, string> = ${JSON.stringify(files)}\n`)
  writeFileSync(join(dir, 'a.md'), 'No code here.\n')
  return exec(['--root', join(__dirname, '..'), '--src', join(dir, 'a.md'), '--intro', module])
}
// Runs the script with these arguments; --root is the repo's unless the arguments name one.
function node(...args: string[]) {
  const root = args.includes('--root') ? [] : ['--root', join(__dirname, '..')]
  return exec([...root, ...args])
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'doc-types-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

// Most tests here start a real `tsc` over liaise's types and the prelude: about 0.7 s on a
// laptop, up to ~5 s on a CI runner with other test files competing — past vitest's 5 s
// default, which failed Node 22 and 24 on PR #10. The work is bounded, so allow it the time.
describe('check-doc-types', { timeout: 60_000 }, () => {
  it('passes a snippet that uses liaise correctly', async () => {
    const r = await run({ 'a.md': fence("import { createApi, defineRequest } from 'liaise'\nconst getUser = defineRequest<{ id: string }>()({ method: 'GET', path: '/users/:id' })\nconst api = createApi({ baseUrl: '/api', requests: { getUser } })\nvoid api.getUser({ id: '1' })") })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/1 snippet type-checks/)
  })

  it('fails a snippet with a wrong option, naming the file and line', async () => {
    const r = await run({ 'a.md': 'Intro\n' + fence("import { createApi } from 'liaise'\ncreateApi({ baseUrl: '/api', requests: {}, timout: 3000 })") })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/a\.md:5: .*timout/)
  })

  it('knows the placeholders from the prelude', async () => {
    const r = await run({ 'a.md': fence("show('hello'); render([]); const u: User = { id: '1', name: 'Ada' }; void u") })
    expect(r.code).toBe(0)
  })

  it('skips a block marked untyped and counts it', async () => {
    const r = await run({ 'a.md': fence('this is not TypeScript', '<!-- untyped: shows the shape of a response, not code -->') })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/1 skipped/)
  })

  it('refuses an untyped marker without a reason', async () => {
    const r = await run({ 'a.md': fence('nope', '<!-- untyped: -->') })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/untyped.*needs a reason/)
  })

  it('type-checks a playground example file as a whole', async () => {
    const r = await run({ 'ex.ts': "import { createApi } from 'liaise'\nconst api = createApi({ baseUrl: 'x', requests: {} })\nvoid api\n" })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/1 snippet type-checks/)
  })

  it('fails a playground example file with a wrong option, naming file and line', async () => {
    const r = await run({ 'ex.ts': "import { createApi } from 'liaise'\ncreateApi({ baseUrl: 'x', requests: {}, timout: 1 })\n" })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/ex\.ts:2: .*timout/)
  })

  it('excludes a block included from a test', async () => {
    const r = await run({ 'a.md': fence('this would not compile', '<!-- tested: some-example -->') })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/0 snippets type-check/)
  })

  it('checks against the prelude client, so a wrong option on api fails', async () => {
    const r = await run({ 'a.md': fence("void api.getUser({ id: '1' }, { timout: 3000 })") })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/timout/)
    expect((await run({ 'b.md': fence("void api.getUsr({ id: '1' })") })).code).toBe(1)
  })

  it('checks an indented fence (a list item) and de-indents it', async () => {
    const r = await run({ 'a.md': "- item\n\n  ```ts\n  import { createApi } from 'liaise'\n  createApi({ baseUrl: '/api', requests: {}, timout: 3000 })\n  ```\n" })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/a\.md:5: .*timout/)
  })

  it('checks a fence that carries a meta string', async () => {
    const r = await run({ 'a.md': "```ts title=\"x.ts\"\nimport { createApi } from 'liaise'\ncreateApi({ baseUrl: '/api', requests: {}, timout: 3000 })\n```\n" })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/a\.md:3: .*timout/)
  })

  it('honours an untyped marker before an indented fence', async () => {
    const r = await run({ 'a.md': "- item\n\n  <!-- untyped: a fragment -->\n  ```ts\n  not code\n  ```\n" })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/1 skipped/)
  })

  it('accepts the MDX untyped marker, and refuses it without a reason', async () => {
    const ok = await run({ 'a.mdx': fence('not code', '{/* untyped: a type sketch */}') })
    expect(ok.code).toBe(0)
    expect(ok.out).toMatch(/1 skipped/)
    const bad = await run({ 'b.mdx': fence('not code', '{/* untyped: */}') })
    expect(bad.code).toBe(1)
    expect(bad.out).toMatch(/untyped.*needs a reason/)
  })

  it('fails the run when the prelude itself has a type error', async () => {
    writeFileSync(join(dir, 'bad-prelude.d.ts'), "declare const broken: import('liaise').NoSuchExport\n")
    writeFileSync(join(dir, 'a.md'), fence('export {}'))
    const r = await exec(['--root', join(__dirname, '..'), '--prelude', join(dir, 'bad-prelude.d.ts'), '--src', join(dir, 'a.md')])
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/bad-prelude\.d\.ts.*NoSuchExport/)
  })

  it('type-checks the intro files as one project: relative imports and TSX', async () => {
    const r = await runIntro({
      'api.ts': "import { createApi } from 'liaise'\nexport const api = createApi({ baseUrl: '/api', requests: {} })\n",
      'View.tsx': "import { useState } from 'react'\nimport { api } from './api'\nexport function View() {\n  const [n] = useState(0)\n  void api\n  return <p>{n}</p>\n}\n",
    })
    expect(r.out).toMatch(/2 intro files/)
    expect(r.code).toBe(0)
  })

  it('fails an intro file with a type error, naming the module, the file and the line', async () => {
    const r = await runIntro({ 'api.ts': "import { createApi } from 'liaise'\n\ncreateApi({ baseUrl: '/api', requests: {}, timout: 1 })\n" })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/files\.ts \(api\.ts\):3: TS\d+ .*timout/)
  })

  // A moved or renamed files.ts must fail the run, not check nothing and pass.
  it('fails the run when --intro names a module that is not there', async () => {
    writeFileSync(join(dir, 'a.md'), 'No code here.\n')
    const r = await node('--src', join(dir, 'a.md'), '--intro', join(dir, 'nope.ts'))
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/^docs:types: .*nope\.ts: the intro module is missing/m)
  })

  it('fails the run without --src when the site has no intro module', async () => {
    writeFileSync(join(dir, 'README.md'), 'No code here.\n')
    const r = await node('--root', dir)
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/^docs:types: site\/src\/intro\/files\.ts: the intro module is missing/m)
  })

  it('names an intro module that exports no FILES, without a stack trace', async () => {
    const module = join(dir, 'files.ts')
    writeFileSync(module, 'export const OTHER = {}\n')
    writeFileSync(join(dir, 'a.md'), 'No code here.\n')
    const r = await node('--src', join(dir, 'a.md'), '--intro', module)
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/^docs:types: .*files\.ts: exports no FILES/m)
    expect(r.out).not.toMatch(/^\s+at /m)
  })

  it("keeps the snippets' prelude out of the intro files", async () => {
    const r = await runIntro({ 'a.ts': "export const u: User = { id: '1', name: 'Ada' }\n" })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/\(a\.ts\):1: TS2304 .*'User'/)
  })
})
