// Rules E-1, E-2, E-4 and E-5 for every entry point (CLAUDE.md, Hard rules). The entries come from
// package.json's `exports`, so a new subpath is checked the moment it is added there. Every file
// is read as text; nothing is imported or run.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

type Target = { types: string; import: string }
const exportsMap = JSON.parse(read('package.json')).exports as Record<string, Target>

// '.' → 'liaise', './testing' → 'liaise/testing'; './dist/testing.js' → 'src/testing.ts'
const entries = Object.entries(exportsMap).map(([key, target]) => ({
  name: key === '.' ? 'liaise' : `liaise/${key.slice(2)}`,
  dist: target.import.replace(/^\.\//, ''),
  src: target.import.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts'),
}))
const subpaths = entries.filter(e => e.name !== 'liaise')

// Relative and bare specifiers of static imports, re-exports and dynamic imports.
const SPECIFIER = /\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
function specifiers(code: string): string[] {
  return [...code.matchAll(SPECIFIER)].map(m => m[1] ?? m[2] ?? m[3])
}

// Block and line comments out, so a JSDoc that mentions `Deno.` or an import example is ignored.
const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

// Modules that only a subpath entry uses: the core importing one pulls server code into every client
// as surely as importing the entry. Named, not derived: a core import would make one shared, and drop
// it from any list read off the import graph.
const subpathOnly = new Map([
  ['src/utils/route-match.ts', 'liaise/server'],
  ['src/utils/server-input.ts', 'liaise/server'],
  ['src/utils/server-output.ts', 'liaise/server'],
])

// Every file a file reaches through relative imports, itself included.
function reachable(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen
  seen.add(file)
  for (const spec of specifiers(stripComments(read(file)))) {
    if (spec.startsWith('.')) reachable(relative(ROOT, resolve(ROOT, dirname(file), spec.replace(/\.js$/, '.ts'))), seen)
  }
  return seen
}

function srcFiles(dir = 'src'): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(d =>
    d.isDirectory() ? srcFiles(join(dir, d.name)) : d.name.endsWith('.ts') ? [join(dir, d.name)] : [])
}

describe('entry points', () => {
  it('lists the entries package.json exports', () => {
    expect(entries.map(e => e.name)).toContain('liaise')
    for (const e of entries) expect(existsSync(join(ROOT, e.src)), `${e.name} → ${e.src}`).toBe(true)
  })

  it('E-1: nothing reachable from src/index.ts imports a subpath, or a module only a subpath uses', () => {
    const forbidden = new Map(subpaths.map(e => [e.src, e.name]))
    for (const [file, entry] of subpathOnly) forbidden.set(file, `${file}, which only ${entry} uses`)
    const selfNames = new Set(entries.map(e => e.name))
    const seen = new Set<string>()
    const walk = (file: string, chain: string[]) => {
      if (seen.has(file)) return
      seen.add(file)
      for (const spec of specifiers(stripComments(read(file)))) {
        // The package importing itself by name ('liaise/middleware') resolves under bundler
        // resolution, and would pull a subpath into the core as surely as a relative import.
        expect(selfNames.has(spec), `${file} imports the package by name: '${spec}'`).toBe(false)
        if (!spec.startsWith('.')) continue
        const next = relative(ROOT, resolve(ROOT, dirname(file), spec.replace(/\.js$/, '.ts')))
        const path = [...chain, next]
        expect(forbidden.has(next), `the core imports ${forbidden.get(next)}: ${path.join(' → ')}`).toBe(false)
        walk(next, path)
      }
    }
    walk('src/index.ts', ['src/index.ts'])
    expect(seen.size).toBeGreaterThan(10)
  })

  it.each([...subpathOnly])('E-1: %s is still one that %s uses', (file, entry) => {
    const src = entries.find(e => e.name === entry)?.src
    expect(src, `${entry} is not in package.json's exports`).toBeDefined()
    expect(reachable(src!).has(file)).toBe(true)
  })

  it('E-2: package.json declares no dependency a consumer would install, peer and optional included', () => {
    // Every entry ships from this one package.json, so one field covers them all.
    const pkg = JSON.parse(read('package.json')) as Record<string, unknown>
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'])
      expect(Object.keys((pkg[field] ?? {}) as object), field).toEqual([])
  })

  describe('E-4: every entry gets the same checks', () => {
    const size = stripComments(read('scripts/size.mjs'))
    const rows = [...(/const entries = \{([\s\S]*?)\n\}/.exec(size)?.[1] ?? '').matchAll(/'([^']+)':\s*`([^`]*)`/g)]
      .map(m => ({ name: m[1], text: m[2] }))
    const budgets = new Map([...(/const budgets = \{([^\n]*)\}/.exec(size)?.[1] ?? '').matchAll(/'([^']+)':\s*(\d+)/g)]
      .map(m => [m[1], Number(m[2])]))
    const typesCompat = specifiers(stripComments(read('scripts/types-compat/use.ts')))
    const smoke = specifiers(stripComments(read('scripts/smoke-installed.mjs')))

    it.each(entries)('$name has a size row with a budget in scripts/size.mjs', ({ dist }) => {
      // size.mjs treats a row without a budget as unlimited, so a row alone would never fail CI.
      const budgeted = rows.filter(r => r.text.includes(`./${dist}`)).map(r => [r.name, budgets.get(r.name) ?? 0] as const)
      expect(budgeted.length, `no row imports ./${dist}`).toBeGreaterThan(0)
      expect(budgeted.filter(([, b]) => b > 0), `rows for ./${dist} without a budget`).toEqual(budgeted)
    })
    it.each(entries)('$name is imported in scripts/types-compat/use.ts', ({ name }) => {
      expect(typesCompat).toContain(name)
    })
    it.each(entries)('$name is imported in scripts/smoke-installed.mjs', ({ name }) => {
      expect(smoke).toContain(name)
    })
  })

  it('E-5: no file in src/ uses a runtime-specific API', () => {
    const found = srcFiles().flatMap(file => {
      const code = stripComments(read(file))
      const nodeImports = specifiers(code).filter(s => s.startsWith('node:')).map(s => `${file}: ${s}`)
      // Any mention outside a comment: Deno.env, Deno?.env, typeof Bun, globalThis.Deno.
      const globals = [...code.matchAll(/\b(Bun|Deno)\b/g)].map(m => `${file}: ${m[1]}`)
      return [...nodeImports, ...globals]
    })
    expect(found).toEqual([])
  })
})
