// ParamsOf<S>: a client's param type from a server's schema (spec D-6). These run against the real
// Zod 4 ('zod/v4'; the 'zod' name is aliased to the test stand-in), because the rule turns on
// Zod's own types: coerce's `unknown` input and default's optional input.
import { describe, it, expectTypeOf } from 'vitest'
import { z } from 'zod/v4'
import { z as standIn } from 'zod'
import { createApi, defineRequest } from '../src/index.js'
import type { ParamsOf, Result } from '../src/index.js'

describe('ParamsOf', () => {
  it('takes a coerced field from its output, since its input is unknown', () => {
    const s = z.object({ since: z.coerce.number() })
    expectTypeOf<ParamsOf<typeof s>>().toEqualTypeOf<{ since: number }>()
  })

  it('makes a defaulted field optional', () => {
    const s = z.object({ limit: z.number().default(20) })
    expectTypeOf<ParamsOf<typeof s>>().toEqualTypeOf<{ limit?: number | undefined }>()
  })

  it('makes a coerced field with a default optional, and a number', () => {
    const s = z.object({ limit: z.coerce.number().default(20) })
    expectTypeOf<ParamsOf<typeof s>>().toEqualTypeOf<{ limit?: number | undefined }>()
  })

  it('keeps a trimmed string a string, and an optional field optional', () => {
    const s = z.object({ q: z.string().trim(), tag: z.string().optional() })
    expectTypeOf<ParamsOf<typeof s>>().toEqualTypeOf<{ q: string; tag?: string | undefined }>()
  })

  it('takes a transformed field from its input, which is what the client sends', () => {
    const s = z.object({ ids: z.string().transform(v => v.split(',')) })
    expectTypeOf<ParamsOf<typeof s>>().toEqualTypeOf<{ ids: string }>()
  })

  it('takes an array of coerced values from its output, as a repeated query key sends it', () => {
    const s = z.object({ ids: z.array(z.coerce.number()), tags: z.array(z.string()).optional() })
    expectTypeOf<ParamsOf<typeof s>>().toEqualTypeOf<{ ids: number[]; tags?: string[] | undefined }>()
  })

  it('keeps a field that is unknown on both sides unknown', () => {
    const s = z.object({ meta: z.unknown() })
    expectTypeOf<ParamsOf<typeof s>>().toEqualTypeOf<{ meta: unknown }>()
  })

  it('maps top-level fields only: a coerced field inside a nested object keeps its unknown input', () => {
    const s = z.object({ since: z.coerce.number(), filter: z.object({ limit: z.coerce.number() }) })
    expectTypeOf<ParamsOf<typeof s>>().toEqualTypeOf<{ since: number; filter: { limit: unknown } }>()
  })

  it('falls back to the output type for a schema with no input phantom', () => {
    const s = standIn.object({ id: standIn.string() })
    expectTypeOf<ParamsOf<typeof s>>().toEqualTypeOf<{ id: string }>()
  })

  it('types an endpoint exactly like a hand-written params type', () => {
    const input = z.object({ id: z.string(), since: z.coerce.number(), limit: z.number().default(20) })
    type Note = { id: string; body: string }
    const fromSchema = defineRequest<Note[], ParamsOf<typeof input>>()({ method: 'GET', path: '/notes/:id' })
    const byHand = defineRequest<Note[], { id: string; since: number; limit?: number }>()({ method: 'GET', path: '/notes/:id' })
    const api = createApi({ baseUrl: 'https://api.test', requests: { fromSchema, byHand } })

    expectTypeOf(api.fromSchema).parameter(0).toEqualTypeOf<Parameters<typeof api.byHand>[0]>()
    expectTypeOf(api.fromSchema({ id: 'a', since: 1 })).toEqualTypeOf<Promise<Result<Note[]>>>()
    // @ts-expect-error — since is required, and a number
    api.fromSchema({ id: 'a', since: '1' })
  })
})
