import { describe, it, expect } from 'vitest'
import { z } from 'zod/v4'
import { defineRequest } from 'liaise'
import { readInput } from '../src/utils/server-input.js'

const web = (url: string, init?: RequestInit) => new globalThis.Request(`http://host${url}`, init)
const json = (body: unknown, type = 'application/json'): RequestInit => ({
  method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': type },
})

const getNotes = defineRequest<unknown, Record<string, unknown>>()({ method: 'GET', path: '/notes/:folder' })
const putNote = defineRequest<unknown, Record<string, unknown>>()({ method: 'PUT', path: '/notes/:id' })

async function failure(result: Awaited<ReturnType<typeof readInput>>) {
  if (result.ok) throw new Error('expected a failure')
  return { status: result.response.status, body: await result.response.json() }
}

describe('readInput', () => {
  it('reads the query for a GET and merges the path params', async () => {
    const input = z.object({ folder: z.string(), since: z.coerce.number(), tag: z.array(z.string()) })
    const result = await readInput(getNotes, web('/notes/x?since=5&tag=a&tag=b'), { folder: 'x' }, input)
    expect(result).toEqual({ ok: true, value: { folder: 'x', since: 5, tag: ['a', 'b'] } })
  })

  it('reads a JSON body for a PUT, and a path param beats a same-named body field', async () => {
    const input = z.object({ id: z.string(), body: z.string() })
    const result = await readInput(putNote, web('/notes/n1', json({ id: 'evil', body: 'hi' })), { id: 'n1' }, input)
    expect(result).toEqual({ ok: true, value: { id: 'n1', body: 'hi' } })
  })

  it('hands a handler plain objects, never the matcher\'s null-prototype one', async () => {
    const result = await readInput(getNotes, web('/notes/x'), Object.assign(Object.create(null), { folder: 'x' }), undefined)
    expect(result.ok && Object.getPrototypeOf(result.value)).toBe(Object.prototype)
  })

  it('bodyAs: query on a POST reads the query', async () => {
    const post = defineRequest<unknown, Record<string, unknown>>()({ method: 'POST', path: '/q', bodyAs: 'query' })
    const result = await readInput(post, web('/q?a=1', { method: 'POST', body: '{"a":2}', headers: { 'content-type': 'text/plain' } }), {}, undefined)
    expect(result).toEqual({ ok: true, value: { a: '1' } })
  })

  it('bodyAs: body on a DELETE reads the body', async () => {
    const del = defineRequest<unknown, Record<string, unknown>>()({ method: 'DELETE', path: '/d', bodyAs: 'body' })
    const init = { method: 'DELETE', body: '{"ids":[1,2]}', headers: { 'content-type': 'application/json; charset=utf-8' } }
    const result = await readInput(del, web('/d?ignored=1', init), {}, undefined)
    expect(result).toEqual({ ok: true, value: { ids: [1, 2] } })
  })

  it('answers 415 unsupported for a body that is not JSON', async () => {
    const result = await readInput(putNote, web('/notes/n1', json('hello', 'text/plain')), { id: 'n1' }, undefined)
    expect(await failure(result)).toEqual({ status: 415, body: { code: 'unsupported' } })
  })

  it('answers 400 invalid for a body that does not parse as JSON', async () => {
    const result = await readInput(putNote, web('/notes/n1', json('nope')), { id: 'n1' }, undefined)
    expect(await failure(result)).toEqual({ status: 400, body: { code: 'invalid', payload: { issues: [{ message: 'Body is not JSON' }] } } })
  })

  it.each(['null', '[]', '"s"', '3'])('answers 400 invalid for the JSON body %s, which is not an object', async text => {
    const result = await readInput(putNote, web('/notes/n1', json(text)), { id: 'n1' }, undefined)
    expect(await failure(result)).toEqual({
      status: 400, body: { code: 'invalid', payload: { issues: [{ message: 'Body is not a JSON object' }] } },
    })
  })

  it('treats an empty JSON body as no fields, so the path params are validated alone', async () => {
    const result = await readInput(putNote, web('/notes/n1', json('')), { id: 'n1' }, z.object({ id: z.string() }))
    expect(result).toEqual({ ok: true, value: { id: 'n1' } })
    // A body route never reads the query, even with no body.
    const withQuery = await readInput(putNote, web('/notes/n1?since=5', json('')), { id: 'n1' }, undefined)
    expect(withQuery).toEqual({ ok: true, value: { id: 'n1' } })
  })

  it('sends an issue at the root with an empty path, or with none', async () => {
    const strict = await readInput(getNotes, web('/notes/x?extra=1'), { folder: 'x' }, z.strictObject({ folder: z.string() }))
    expect((await failure(strict)).body.payload.issues).toEqual([{ message: expect.any(String), path: [] }])
    const bare = { '~standard': { version: 1, vendor: 't', validate: () => ({ issues: [{ message: 'no' }] }) } } as never
    const none = await readInput(getNotes, web('/notes/x'), { folder: 'x' }, bare)
    expect((await failure(none)).body.payload.issues).toEqual([{ message: 'no' }])
  })

  it('answers 400 with the issues as { message, path } and nothing else', async () => {
    const input = z.object({ folder: z.string(), since: z.number() })
    const result = await readInput(getNotes, web('/notes/x?since=abc'), { folder: 'x' }, input)
    const { status, body } = await failure(result)
    expect(status).toBe(400)
    expect(body).toEqual({ code: 'invalid', payload: { issues: [{ message: expect.any(String), path: ['since'] }] } })
    expect(Object.keys(body.payload.issues[0]).sort()).toEqual(['message', 'path'])
    expect(Object.keys(body.payload)).toEqual(['issues'])
  })

  it('passes the flat object through when there is no input schema', async () => {
    const result = await readInput(getNotes, web('/notes/x?a=1&a=2&b=3'), { folder: 'x' }, undefined)
    expect(result).toEqual({ ok: true, value: { a: ['1', '2'], b: '3', folder: 'x' } })
  })

  it('runs an async schema', async () => {
    const input = z.object({ folder: z.string().refine(async v => v === 'x', 'not x') })
    expect((await readInput(getNotes, web('/notes/x'), { folder: 'x' }, input)).ok).toBe(true)
    const bad = await readInput(getNotes, web('/notes/y'), { folder: 'y' }, input)
    expect((await failure(bad)).status).toBe(400)
  })

  it('never throws: a body that cannot be read is a 400, a throwing schema is a 500', async () => {
    const broken = web('/notes/n1', json({ a: 1 }))
    await broken.text()
    const unreadable = await readInput(putNote, broken, { id: 'n1' }, undefined)
    expect((await failure(unreadable)).status).toBe(400)

    const throwing = { '~standard': { version: 1, vendor: 't', validate: () => { throw new Error('boom') } } } as never
    const result = await readInput(getNotes, web('/notes/x'), { folder: 'x' }, throwing)
    expect(await failure(result)).toEqual({ status: 500, body: { code: 'internal' } })
  })
})
