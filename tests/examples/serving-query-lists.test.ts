import { describe, it, expect, expectTypeOf } from 'vitest'
import { createApi } from 'liaise'
import { implement, mount } from 'liaise/server'
import { fetchFrom } from 'liaise/testing'

// example:serving-query-lists:start
import { z } from 'zod/v4'
import { defineRequest, type ParamsOf } from 'liaise'

// A key sent twice or more arrives as an array, once as a string, and not at all as undefined.
const list = <T extends z.ZodType>(item: T) =>
  z.preprocess(value => (value === undefined ? [] : Array.isArray(value) ? value : [value]), z.array(item))

// 'true' and 'false' only. z.coerce.boolean() would read 'false' as true.
const flag = z.preprocess(value => (value === 'true' ? true : value === 'false' ? false : value), z.boolean())

const listNotesInput = z.object({ tag: list(z.string()), archived: flag.optional() })

type Note = { id: string; tags: string[] }
const listNotes = defineRequest<Note[], ParamsOf<typeof listNotesInput>>()({ method: 'GET', path: '/notes' })
// example:serving-query-lists:end

const received: unknown[] = []
const handler = mount([implement(listNotes, { input: listNotesInput }, input => {
  received.push(input)
  return { data: [] }
})])
const api = createApi({ baseUrl: 'https://api.test', requests: { listNotes }, fetch: fetchFrom(handler) })

describe('serving query lists example', () => {
  it('types the client params from the schema', () => {
    expectTypeOf<ParamsOf<typeof listNotesInput>>().toEqualTypeOf<{ tag: string[]; archived?: boolean | undefined }>()
  })

  it('hands the handler an array for two values, one value or none', async () => {
    received.length = 0
    for (const tag of [['a', 'b'], ['a'], []]) expect((await api.listNotes({ tag })).error).toBeNull()
    expect(received).toEqual([{ tag: ['a', 'b'] }, { tag: ['a'] }, { tag: [] }])
  })

  it('reads the query as the client sent it: a repeated key, a single one, an absent one', async () => {
    received.length = 0
    for (const query of ['?tag=a&tag=b', '?tag=a', '']) {
      expect((await handler(new Request(`https://api.test/notes${query}`))).status).toBe(200)
    }
    expect(received).toEqual([{ tag: ['a', 'b'] }, { tag: ['a'] }, { tag: [] }])
  })

  it('reads archived=false as false, where z.coerce.boolean() reads it as true', async () => {
    received.length = 0
    await api.listNotes({ tag: [], archived: false })
    await api.listNotes({ tag: [], archived: true })
    await api.listNotes({ tag: [] })
    expect(received).toEqual([{ tag: [], archived: false }, { tag: [], archived: true }, { tag: [] }])
    expect(z.coerce.boolean().parse('false')).toBe(true)
    const odd = await handler(new Request('https://api.test/notes?archived=yes'))
    expect(odd.status).toBe(400)
  })
})
