// implement(): the compiler checks the server's schemas and handler against the definition
// (spec §5.2a, D-8). Real Zod 4 ('zod/v4'), because the input check reads Zod's own types
// through ParamsOf.
import { describe, it, expectTypeOf } from 'vitest'
import { z } from 'zod/v4'
import { defineRequest, Request } from 'liaise'
import { implement } from 'liaise/server'
import type { HandlerContext, Route } from 'liaise/server'

type Note = { id: string; body: string; updatedAt: number }
const saveNote = defineRequest<Note, { id: string; body: string; since: number }>()({
  method: 'PUT', path: '/notes/:id', errors: { conflict: 409 },
})
const saveNoteInput = z.object({ id: z.string(), body: z.string(), since: z.coerce.number() })
const conflictPayload = z.object({ current: z.number() })
const note: Note = { id: 'n1', body: 'hi', updatedAt: 1 }

describe('implement: the input schema', () => {
  it('accepts a schema that matches the definition, and types the input as its output', () => {
    const route = implement(saveNote, { input: saveNoteInput }, async (input, ctx) => {
      expectTypeOf(input).toEqualTypeOf<{ id: string; body: string; since: number }>()
      expectTypeOf(ctx).toEqualTypeOf<HandlerContext>()
      return { data: note }
    })
    expectTypeOf(route).toEqualTypeOf<Route>()
  })

  it('refuses a schema missing a field', () => {
    // @ts-expect-error — the schema has no `since`
    implement(saveNote, { input: z.object({ id: z.string(), body: z.string() }) }, () => ({ data: note }))
  })

  it('refuses a field typed differently from the definition', () => {
    // @ts-expect-error — `since` is a number in the definition
    implement(saveNote, { input: z.object({ id: z.string(), body: z.string(), since: z.string() }) }, () => ({ data: note }))
  })

  it('names the mismatch in the error', () => {
    const wrong = z.object({ id: z.string(), body: z.string(), since: z.string() })
    type Schemas = Parameters<typeof implement<{ id: string; body: string; since: number }, Note, 'conflict', typeof wrong>>[1]
    expectTypeOf<Schemas>().toHaveProperty('__inputSchemaDoesNotMatchTheDefinition')
  })

  it('types the input as unknown when there is no input schema', () => {
    implement(saveNote, {}, input => {
      expectTypeOf(input).toEqualTypeOf<unknown>()
      return { data: note }
    })
  })
})

describe('implement: what the handler returns', () => {
  it('accepts data, a 2xx status, headers and a declared error', () => {
    implement(saveNote, { input: saveNoteInput }, async () => ({ data: note, status: 201, headers: { 'x-a': '1' } }))
    implement(saveNote, { input: saveNoteInput }, () => ({ error: { code: 'conflict', payload: { current: 2 } } }))
    implement(saveNote, { input: saveNoteInput }, async input =>
      input.since > 1 ? { error: { code: 'conflict' as const } } : { data: note })
  })

  it('refuses data of the wrong shape', () => {
    // @ts-expect-error — `data` must be a Note
    implement(saveNote, { input: saveNoteInput }, async () => ({ data: { id: 'n1' } }))
  })

  it('refuses an error code the definition does not declare', () => {
    // @ts-expect-error — only `conflict` is declared
    implement(saveNote, { input: saveNoteInput }, async () => ({ error: { code: 'locked' } }))
  })

  it('refuses any error code when the definition declares none', () => {
    const getNote = defineRequest<Note, { id: string }>()({ method: 'GET', path: '/notes/:id' })
    // @ts-expect-error — getNote declares no errors
    implement(getNote, {}, () => ({ error: { code: 'conflict' } }))
  })
})

describe('implement: error payload schemas', () => {
  it('accepts a schema for a declared name', () => {
    implement(saveNote, { input: saveNoteInput, errors: { conflict: conflictPayload } }, () => ({ data: note }))
  })

  it('refuses a schema for a name the definition does not declare', () => {
    // @ts-expect-error — `locked` is not declared
    implement(saveNote, { input: saveNoteInput, errors: { locked: conflictPayload } }, () => ({ data: note }))
  })
})

describe('implement: params a server cannot read', () => {
  const upload = new Request<FormData, Note>({ method: 'POST', path: '/upload' })

  it('refuses a definition whose params are FormData', () => {
    // @ts-expect-error — v1 reads JSON or a query string, not form data
    implement(upload, {}, () => ({ data: note }))
  })

  it('names the reason in the error', () => {
    type Schemas = Parameters<typeof implement<FormData, Note, string, undefined>>[1]
    expectTypeOf<Schemas>().toHaveProperty('__paramsMustBeAPlainObject')
  })

  it('accepts a new Request with plain params, and any error code', () => {
    const legacy = new Request<{ id: string }, Note>({ method: 'GET', path: '/notes/:id' })
    implement(legacy, { input: z.object({ id: z.string() }) }, input => {
      expectTypeOf(input).toEqualTypeOf<{ id: string }>()
      return { error: { code: 'anything' } }
    })
  })
})

describe('implement: path params', () => {
  // The definition doesn't name `id`, so PathParams types it `string | number`.
  const getNote = defineRequest<Note>()({ method: 'GET', path: '/notes/:id' })
  const handler = () => ({ data: note })

  it('accepts a schema typing a path param string, a coerced number, or either', () => {
    implement(getNote, { input: z.object({ id: z.string() }) }, input => {
      expectTypeOf(input).toEqualTypeOf<{ id: string }>()
      return handler()
    })
    implement(getNote, { input: z.object({ id: z.coerce.number() }) }, input => {
      expectTypeOf(input).toEqualTypeOf<{ id: number }>()
      return handler()
    })
    implement(getNote, { input: z.object({ id: z.union([z.string(), z.number()]) }) }, handler)
  })

  it('refuses a path param of another type, or a missing one', () => {
    // @ts-expect-error — a path param is a string or a number
    implement(getNote, { input: z.object({ id: z.boolean() }) }, handler)
    // @ts-expect-error — a single literal is narrower than what the client may send
    implement(getNote, { input: z.object({ id: z.literal('a') }) }, handler)
    // @ts-expect-error — the schema has no `id`
    implement(getNote, { input: z.object({}) }, handler)
    // @ts-expect-error — `extra` is required by the schema but not sent by the client
    implement(getNote, { input: z.object({ id: z.string(), extra: z.string() }) }, handler)
  })

  it('keeps the exact check for a field the definition types as string', () => {
    const byTag = defineRequest<Note, { tag: string }>()({ method: 'GET', path: '/notes/:id' })
    implement(byTag, { input: z.object({ id: z.string(), tag: z.string() }) }, handler)
    // @ts-expect-error — `tag` is a string in the definition
    implement(byTag, { input: z.object({ id: z.string(), tag: z.coerce.number() }) }, handler)
  })
})
