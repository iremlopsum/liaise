import { describe, it, expect } from 'vitest'
import { compileRoute, matchRoute, routeKey } from '../src/utils/route-match.js'
import { buildUrl, PATH_TOKEN } from '../src/utils/path-params.js'

const match = (method: string, template: string, path: string, query = '') =>
  matchRoute(compileRoute(method, template), path, new URLSearchParams(query))

describe('matchRoute', () => {
  it('captures a path param, with or without a trailing slash', () => {
    expect(match('GET', '/notes/:id', '/notes/n1')).toEqual({ id: 'n1' })
    expect(match('GET', '/notes/:id', '/notes/n1/')).toEqual({ id: 'n1' })
  })

  it('does not match a path with the param missing or empty', () => {
    expect(match('GET', '/notes/:id', '/notes')).toBeNull()
    expect(match('GET', '/notes/:id', '/notes/')).toBeNull()
    expect(match('GET', '/notes/:id', '/notes//')).toBeNull()
  })

  it('does not match a path with extra or different segments', () => {
    expect(match('GET', '/notes/:id', '/notes/n1/extra')).toBeNull()
    expect(match('GET', '/notes/:id', '/other/n1')).toBeNull()
  })

  it('captures several params', () => {
    expect(match('GET', '/orgs/:org/repos/:repo', '/orgs/acme/repos/liaise')).toEqual({ org: 'acme', repo: 'liaise' })
  })

  it('matches literal text after a token in the same segment', () => {
    expect(match('GET', '/users/:id.json', '/users/42.json')).toEqual({ id: '42' })
    expect(match('GET', '/users/:id.json', '/users/42')).toBeNull()
  })

  it('needs a repeated param to carry the same value every time', () => {
    expect(match('GET', '/orgs/:id/members/:id', '/orgs/a/members/a')).toEqual({ id: 'a' })
    expect(match('GET', '/orgs/:id/members/:id', '/orgs/a/members/b')).toBeNull()
  })

  it('needs the query pairs the template names', () => {
    expect(match('POST', '/items/bulk?dryRun=false', '/items/bulk', 'dryRun=false')).toEqual({})
    expect(match('POST', '/items/bulk?dryRun=false', '/items/bulk', 'dryRun=false&x=1')).toEqual({})
    expect(match('POST', '/items/bulk?dryRun=false', '/items/bulk')).toBeNull()
    expect(match('POST', '/items/bulk?dryRun=false', '/items/bulk', 'dryRun=true')).toBeNull()
  })

  it('reads back a value the client built, and returns null on a malformed escape (RF 1)', () => {
    const built = buildUrl('https://x', '/files/:name', { name: 'a/b c?%' }).url
    expect(match('GET', '/files/:name', new URL(built).pathname)).toEqual({ name: 'a/b c?%' })
    expect(() => match('GET', '/files/:name', '/files/%E0%A4%A')).not.toThrow()
    expect(match('GET', '/files/:name', '/files/%E0%A4%A')).toBeNull()
  })

  it('treats a colon inside a segment as literal text', () => {
    expect(match('GET', '/time/12:30', '/time/12:30')).toEqual({})
    expect(match('GET', '/time/12:30', '/time/12:45')).toBeNull()
    expect(match('GET', '/time/12:30', '/time/12')).toBeNull()
  })

  it('matches params named like Object.prototype members', () => {
    expect(match('GET', '/x/:constructor', '/x/a')).toEqual({ constructor: 'a' })
    expect(match('GET', '/x/:toString', '/x/a')).toEqual({ toString: 'a' })
    const proto = match('GET', '/x/:__proto__', '/x/a')
    expect(proto && Object.keys(proto)).toEqual(['__proto__'])
    expect(match('GET', '/x/:constructor/y/:constructor', '/x/a/y/b')).toBeNull()
  })

  it('matches literal text the URL parser percent-encodes', () => {
    for (const [template, url] of [
      ['/café/:id', 'https://x/café/1'],
      ['/my files/:id', 'https://x/my files/1'],
      ['/files/:id.é ok', 'https://x/files/1.é ok'],
    ]) {
      const { pathname } = new URL(url)
      expect(pathname).toContain('%')
      expect(match('GET', template, pathname), template).toEqual({ id: '1' })
    }
    expect(match('GET', '/café/:id', '/cafe/1')).toBeNull()
  })

  it('reads a template without a leading slash as the client does', () => {
    expect(match('GET', 'notes/:id', '/notes/1')).toEqual({ id: '1' })
    expect(match('GET', 'notes/:id', '/1')).toBeNull()
    expect(routeKey(compileRoute('GET', 'notes/:id'))).toBe(routeKey(compileRoute('GET', '/notes/:id')))
    expect(compileRoute('GET', 'notes/:id').template).toBe('/notes/:id')
  })
})

describe('compileRoute and routeKey', () => {
  it('keys a route by method and normalized template, ignoring param names', () => {
    expect(routeKey(compileRoute('get', '/a/:x/'))).toBe(routeKey(compileRoute('GET', '/a/:y')))
    expect(routeKey(compileRoute('GET', '/a/:x'))).not.toBe(routeKey(compileRoute('POST', '/a/:x')))
    expect(routeKey(compileRoute('GET', '/a/:x'))).not.toBe(routeKey(compileRoute('GET', '/a/b')))
  })

  it('keys fixed query pairs in any order as one route', () => {
    expect(routeKey(compileRoute('GET', '/a?x=1&y=2'))).toBe(routeKey(compileRoute('GET', '/a?y=2&x=1')))
    expect(routeKey(compileRoute('GET', '/a?x=1&x=2'))).toBe(routeKey(compileRoute('GET', '/a?x=2&x=1')))
    expect(routeKey(compileRoute('GET', '/a?x=1&y=2'))).not.toBe(routeKey(compileRoute('GET', '/a?x=1')))
    expect(routeKey(compileRoute('GET', '/a?x=1'))).not.toBe(routeKey(compileRoute('GET', '/a?x=2')))
  })

  it("leaves the shared PATH_TOKEN's lastIndex at 0 for its next exec or test caller", () => {
    compileRoute('GET', '/orgs/:org/repos/:repo')
    expect(PATH_TOKEN.lastIndex).toBe(0)
  })

  it('counts the segments with no token as literals', () => {
    expect(compileRoute('GET', '/orgs/:org/repos').literals).toBe(2)
    expect(compileRoute('GET', '/users/:id.json').literals).toBe(1)
  })
})
