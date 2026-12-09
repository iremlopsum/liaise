import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod/v4'
import { defineRequest } from 'liaise'
import { implement } from 'liaise/server'

type Note = { id: string; body: string }
const saveNote = defineRequest<Note, { id: string; body: string }>()({
  method: 'PUT', path: '/notes/:id', errors: { conflict: 409 },
})
const saveNoteInput = z.object({ id: z.string(), body: z.string() })
const ROUTE = Symbol.for('liaise.route')

describe('implement', () => {
  it("returns a route with the definition's method and path", () => {
    const route = implement(saveNote, { input: saveNoteInput }, async input => ({ data: input }))
    expect(route).toEqual({ method: 'PUT', path: '/notes/:id' })
  })

  it('never calls the handler at construction', () => {
    const handler = vi.fn(() => ({ data: { id: 'n1', body: '' } }))
    implement(saveNote, { input: saveNoteInput }, handler)
    expect(handler).not.toHaveBeenCalled()
  })

  it('keeps what mount needs under a hidden stamp that a spread copy loses', () => {
    const handler = async () => ({ data: { id: 'n1', body: '' } })
    const errors = { conflict: z.object({ current: z.number() }) }
    const route = implement(saveNote, { input: saveNoteInput, errors }, handler)
    const parts = (route as unknown as Record<symbol, Record<string, unknown>>)[ROUTE]
    expect(parts).toMatchObject({ definition: saveNote, input: saveNoteInput, errors, handler })
    expect(parts.compiled).toMatchObject({ method: 'PUT', template: '/notes/:id' })
    expect(Object.keys(route)).toEqual(['method', 'path'])
    expect(ROUTE in { ...route }).toBe(false)
  })

  it('never throws on arguments plain JS got wrong', () => {
    const bad = [
      [null, null, null],
      [{}, undefined, undefined],
      [{ config: { method: 42, path: {} } }, 'schemas', 'handler'],
      [saveNote, null, null],
    ] as const
    const loose = implement as unknown as (...a: unknown[]) => Record<string | symbol, unknown>
    for (const args of bad) expect(() => loose(...args)).not.toThrow()
    const broken = loose(saveNote, null, null)
    expect(broken).toMatchObject({ method: 'PUT', path: '/notes/:id' })
  })
})
