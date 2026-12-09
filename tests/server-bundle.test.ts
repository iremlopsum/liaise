// The server's validator must never reach a client bundle. A contract package keeps its schemas in
// one file and its definitions in another, and the definitions import the schemas with `import type`.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { build } from 'esbuild'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
let dir: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'liaise-bundle-'))
  writeFileSync(join(dir, 'schemas.ts'), `
import { z } from 'zod/v4'
export const listNotesInput = z.object({ folder: z.string(), limit: z.coerce.number().default(20) })
`)
  writeFileSync(join(dir, 'requests.ts'), `
import { defineRequest, type ParamsOf } from 'liaise'
import type { listNotesInput } from './schemas'
export const listNotes = defineRequest<string[], ParamsOf<typeof listNotesInput>>()({ method: 'GET', path: '/folders/:folder/notes' })
`)
  writeFileSync(join(dir, 'client.ts'), `
import { createApi } from 'liaise'
import { listNotes } from './requests'
export const api = createApi({ baseUrl: 'https://api.test', requests: { listNotes } })
`)
  // The control: the same client, with the schemas imported as a value and used.
  writeFileSync(join(dir, 'requests-value.ts'), `
import { defineRequest } from 'liaise'
import { listNotesInput } from './schemas'
export const listNotes = defineRequest<string[], Record<string, never>>()({ method: 'GET', path: '/folders/:folder/notes' })
export const input = listNotesInput
`)
  writeFileSync(join(dir, 'client-value.ts'), `
import { createApi } from 'liaise'
import { listNotes, input } from './requests-value'
console.log(input)
export const api = createApi({ baseUrl: 'https://api.test', requests: { listNotes } })
`)
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

async function bundle(entry: string): Promise<string> {
  const result = await build({
    entryPoints: [join(dir, entry)],
    bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2020',
    // 'liaise' is the source, as in the vitest alias; 'zod' resolves from the repo's node_modules.
    alias: { liaise: join(root, 'src/index.ts') },
    nodePaths: [join(root, 'node_modules')],
    logLevel: 'silent',
  })
  return result.outputFiles[0]!.text
}

describe('a client bundle', () => {
  it('holds no validator when the definitions import the schemas with import type', async () => {
    const out = await bundle('client.ts')
    expect(out).toContain('createApi')
    expect(out).not.toContain('ZodObject')
    expect(out).not.toContain('compileRoute')
  })

  it('does hold the validator when the schemas are a value import (the control)', async () => {
    const out = await bundle('client-value.ts')
    expect(out).toContain('ZodObject')
  })
})
