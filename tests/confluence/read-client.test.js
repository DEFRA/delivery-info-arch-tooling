/**
 * Unit tests for confluence/read-client.js
 */

const {
  createClient,
  resolveAuth,
  parsePageId,
  resolveShortLink,
  pageUrl
} = require('../../lib/confluence/read-client')

const AUTH = { username: 'user@defra.gov.uk', apiToken: 'token-123' }

/**
 * Build a minimal fetch Response stub.
 */
function fakeResponse ({ ok = true, status = 200, statusText = 'OK', body = {}, url = '' } = {}) {
  return {
    ok,
    status,
    statusText,
    url,
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body))
  }
}

/**
 * Answer each fetch from a table keyed by the URL below the site, and
 * 404 for any URL the table does not name.
 */
function routeFetch (routes) {
  global.fetch.mockImplementation(async url => {
    const key = url.replace('https://example.atlassian.net', '')
    if (key in routes) return fakeResponse({ body: routes[key] })
    return fakeResponse({ ok: false, status: 404, statusText: 'Not Found', body: { errors: [{ title: `no route for ${key}` }] } })
  })
}

describe('read-client', () => {
  const savedEnv = {}

  beforeEach(() => {
    for (const key of ['CONFLUENCE_USERNAME', 'CONFLUENCE_USER_EMAIL', 'CONFLUENCE_API_TOKEN']) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    global.fetch = jest.fn()
  })

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    delete global.fetch
  })

  describe('resolveAuth', () => {
    it('should use explicit options first', () => {
      expect(resolveAuth(AUTH)).toEqual(AUTH)
    })

    it('should fall back to environment variables', () => {
      process.env.CONFLUENCE_USERNAME = 'env@defra.gov.uk'
      process.env.CONFLUENCE_API_TOKEN = 'env-token'
      expect(resolveAuth()).toEqual({ username: 'env@defra.gov.uk', apiToken: 'env-token' })
    })

    it('should accept CONFLUENCE_USER_EMAIL as the username', () => {
      process.env.CONFLUENCE_USER_EMAIL = 'email@defra.gov.uk'
      process.env.CONFLUENCE_API_TOKEN = 'env-token'
      expect(resolveAuth().username).toBe('email@defra.gov.uk')
    })

    it('should throw when credentials are missing', () => {
      expect(() => resolveAuth()).toThrow(/Missing credentials/)
      expect(() => resolveAuth({ username: 'only-user' })).toThrow(/CONFLUENCE_API_TOKEN: NOT SET/)
    })
  })

  describe('parsePageId', () => {
    it('should pass through a bare numeric ID', () => {
      expect(parsePageId('123456')).toBe('123456')
      expect(parsePageId(123456)).toBe('123456')
    })

    it('should extract the ID from a spaces URL', () => {
      expect(parsePageId('https://eaflood.atlassian.net/wiki/spaces/EUDP/pages/123456/Some+Title')).toBe('123456')
    })

    it('should extract the ID from a viewpage.action URL', () => {
      expect(parsePageId('https://eaflood.atlassian.net/wiki/pages/viewpage.action?pageId=98765')).toBe('98765')
    })

    it('should extract a pageId query parameter', () => {
      expect(parsePageId('https://eaflood.atlassian.net/wiki/some/path?foo=1&pageId=555')).toBe('555')
    })

    it('should return null for short links and junk', () => {
      expect(parsePageId('https://eaflood.atlassian.net/wiki/x/AbCd12')).toBeNull()
      expect(parsePageId('not a url')).toBeNull()
      expect(parsePageId('')).toBeNull()
      expect(parsePageId(null)).toBeNull()
    })
  })

  describe('pageUrl', () => {
    it('should use the webui link when present', () => {
      const page = { id: '1', _links: { webui: '/spaces/EUDP/pages/1/Title' } }
      expect(pageUrl('https://example.atlassian.net', page))
        .toBe('https://example.atlassian.net/wiki/spaces/EUDP/pages/1/Title')
    })

    it('should fall back to viewpage.action', () => {
      expect(pageUrl('https://example.atlassian.net', { id: '42' }))
        .toBe('https://example.atlassian.net/wiki/pages/viewpage.action?pageId=42')
    })
  })

  describe('createClient', () => {
    it('should normalise the base URL', () => {
      expect(createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net/' }).baseUrl)
        .toBe('https://example.atlassian.net')
      expect(createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net/wiki' }).baseUrl)
        .toBe('https://example.atlassian.net')
    })

    it('should send Basic auth and parse JSON on get', async () => {
      global.fetch.mockResolvedValue(fakeResponse({ body: { id: '123', title: 'Page' } }))
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      const page = await client.get('/api/v2/pages/123')

      expect(page).toEqual({ id: '123', title: 'Page' })
      const [url, options] = global.fetch.mock.calls[0]
      expect(url).toBe('https://example.atlassian.net/wiki/api/v2/pages/123')
      expect(options.headers.Authorization)
        .toBe(`Basic ${Buffer.from('user@defra.gov.uk:token-123').toString('base64')}`)
    })

    it('should send other endpoints to the v1 REST API', async () => {
      global.fetch.mockResolvedValue(fakeResponse({ body: {} }))
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      await client.get('/user/current')

      expect(global.fetch.mock.calls[0][0]).toBe('https://example.atlassian.net/wiki/rest/api/user/current')
    })

    it('should return a v2 page in the v1 content shape the CLI reads', async () => {
      routeFetch({
        '/wiki/api/v2/pages/123?body-format=storage&include-labels=true&include-version=true': {
          id: '123',
          title: 'Page',
          spaceId: '9',
          version: { number: 6, createdAt: '2026-11-05T13:49:02Z', authorId: 'acc-1' },
          labels: { results: [{ name: 'generated' }] },
          body: { storage: { representation: 'storage', value: '<p>Hi</p>' } },
          _links: { webui: '/spaces/EUDP/pages/123/Page' }
        },
        '/wiki/api/v2/spaces/9': { id: '9', key: 'EUDP', name: 'EU DP' },
        '/wiki/api/v2/pages/123/ancestors?limit=250': { results: [{ id: '1', type: 'page' }, { id: '2', type: 'folder' }] },
        '/wiki/api/v2/pages/1': { id: '1', title: 'Programme', spaceId: '9' },
        '/wiki/api/v2/folders/2': { id: '2', title: 'ADR', spaceId: '9' },
        '/wiki/rest/api/user?accountId=acc-1': { accountId: 'acc-1', displayName: 'A Author' }
      })
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      const page = await client.getPage('123')

      expect(page).toMatchObject({
        id: '123',
        title: 'Page',
        type: 'page',
        space: { key: 'EUDP' },
        version: { number: 6, when: '2026-11-05T13:49:02Z', by: { displayName: 'A Author' } },
        ancestors: [{ id: '1', type: 'page', title: 'Programme' }, { id: '2', type: 'folder', title: 'ADR' }],
        metadata: { labels: { results: [{ name: 'generated' }] } },
        body: { storage: { value: '<p>Hi</p>' } },
        _links: { webui: '/spaces/EUDP/pages/123/Page' }
      })
    })

    it('should name the author by account ID when the user lookup fails', async () => {
      routeFetch({
        '/wiki/api/v2/pages/123?body-format=storage&include-labels=true&include-version=true': {
          id: '123', title: 'Page', version: { number: 1, authorId: 'acc-2' }
        },
        '/wiki/api/v2/pages/123/ancestors?limit=250': { results: [] }
      })
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      const page = await client.getPage('123')

      expect(page.version.by.displayName).toBe('acc-2')
    })

    it('should look an ancestor title up once across pages', async () => {
      const pageWith = id => ({ id, title: `Page ${id}`, spaceId: '9', version: { number: 1 } })
      routeFetch({
        '/wiki/api/v2/pages/10?body-format=storage&include-labels=true&include-version=true': pageWith('10'),
        '/wiki/api/v2/pages/11?body-format=storage&include-labels=true&include-version=true': pageWith('11'),
        '/wiki/api/v2/spaces/9': { id: '9', key: 'EUDP', name: 'EU DP' },
        '/wiki/api/v2/pages/10/ancestors?limit=250': { results: [{ id: '2', type: 'folder' }] },
        '/wiki/api/v2/pages/11/ancestors?limit=250': { results: [{ id: '2', type: 'folder' }] },
        '/wiki/api/v2/folders/2': { id: '2', title: 'ADR', spaceId: '9' }
      })
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      await client.getPage('10')
      await client.getPage('11')

      const calls = global.fetch.mock.calls.map(call => call[0])
      expect(calls.filter(url => url.endsWith('/api/v2/folders/2'))).toHaveLength(1)
      expect(calls.filter(url => url.endsWith('/api/v2/spaces/9'))).toHaveLength(1)
    })

    it('should throw with the API message on non-2xx responses', async () => {
      global.fetch.mockResolvedValue(fakeResponse({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        body: { message: 'No content found with id: 999' }
      }))
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      await expect(client.getPage('999')).rejects.toThrow(/404 Not Found[\s\S]*No content found/)
    })

    it('should throw with the v2 error title on non-2xx responses', async () => {
      global.fetch.mockResolvedValue(fakeResponse({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        body: { errors: [{ status: 404, code: 'NOT_FOUND', title: 'Page not found' }] }
      }))
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      await expect(client.getPage('999')).rejects.toThrow(/404 Not Found[\s\S]*Page not found/)
    })

    it('should tolerate non-JSON error bodies', async () => {
      global.fetch.mockResolvedValue(fakeResponse({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        body: '<html>boom</html>'
      }))
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      await expect(client.getPage('1')).rejects.toThrow(/500 Internal Server Error/)
    })

    it('should follow v1 pagination links, which are relative to /wiki', async () => {
      global.fetch
        .mockResolvedValueOnce(fakeResponse({
          body: { results: [{ id: '1' }, { id: '2' }], _links: { next: '/rest/api/content/search?cql=x&start=2' } }
        }))
        .mockResolvedValueOnce(fakeResponse({ body: { results: [{ id: '3' }] } }))
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      const pages = await client.search('x')

      expect(pages.map(p => p.id)).toEqual(['1', '2', '3'])
      expect(global.fetch.mock.calls[1][0])
        .toBe('https://example.atlassian.net/wiki/rest/api/content/search?cql=x&start=2')
    })

    it('should list the child pages of a page, following v2 links that already start with /wiki', async () => {
      routeFetch({
        '/wiki/api/v2/pages/1': { id: '1', title: 'Root', spaceId: '9' },
        '/wiki/api/v2/spaces/9': { id: '9', key: 'EUDP', name: 'EU DP' },
        '/wiki/api/v2/pages/1/direct-children?limit=250': {
          results: [{ id: '2', type: 'page', title: 'A' }, { id: '3', type: 'folder', title: 'F' }],
          _links: { next: '/wiki/api/v2/pages/1/direct-children?limit=250&cursor=abc' }
        },
        '/wiki/api/v2/pages/1/direct-children?limit=250&cursor=abc': { results: [{ id: '4', type: 'page', title: 'B' }] }
      })
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      const pages = await client.getChildren('1')

      expect(pages.map(p => p.id)).toEqual(['2', '4'])
      expect(pages[0]).toMatchObject({ space: { key: 'EUDP' }, _links: { webui: '/spaces/EUDP/pages/2' } })
    })

    it('should walk the descendants of a folder when the ID is not a page', async () => {
      routeFetch({
        '/wiki/api/v2/folders/7': { id: '7', title: 'ADR', spaceId: '9' },
        '/wiki/api/v2/spaces/9': { id: '9', key: 'EUDP', name: 'EU DP' },
        '/wiki/api/v2/folders/7/descendants?limit=250': {
          results: [{ id: '8', type: 'folder' }, { id: '12', type: 'page', title: 'Under a subfolder' }]
        }
      })
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      const pages = await client.getDescendants('7')

      expect(pages.map(p => p.id)).toEqual(['12'])
    })

    it('should stop paginating once the limit is reached', async () => {
      routeFetch({
        '/wiki/api/v2/pages/1': { id: '1', title: 'Root' },
        '/wiki/api/v2/pages/1/direct-children?limit=250': {
          results: [{ id: '2', type: 'page' }, { id: '3', type: 'page' }, { id: '4', type: 'page' }],
          _links: { next: '/wiki/api/v2/next' }
        }
      })
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      const pages = await client.getChildren('1', 2)

      expect(pages).toHaveLength(2)
      expect(global.fetch.mock.calls.map(call => call[0])).not.toContain('https://example.atlassian.net/wiki/api/v2/next')
    })

    it('should list a space\'s pages by looking its ID up from the key', async () => {
      routeFetch({
        '/wiki/api/v2/spaces?keys=EUDP': { results: [{ id: '9', key: 'EUDP', name: 'EU DP' }] },
        '/wiki/api/v2/spaces/9/pages?status=current&limit=250': { results: [{ id: '5', title: 'P' }] }
      })
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      const pages = await client.getSpacePages('EUDP')

      expect(pages).toEqual([expect.objectContaining({ id: '5', space: { key: 'EUDP', name: 'EU DP' } })])
    })

    it('should encode CQL queries in search', async () => {
      global.fetch.mockResolvedValue(fakeResponse({ body: { results: [] } }))
      const client = createClient({ ...AUTH, baseUrl: 'https://example.atlassian.net' })

      await client.search('space=EUDP AND text ~ "gateway"')

      expect(global.fetch.mock.calls[0][0])
        .toContain(`cql=${encodeURIComponent('space=EUDP AND text ~ "gateway"')}`)
    })
  })

  describe('resolveShortLink', () => {
    it('should resolve a short link via its redirect target', async () => {
      global.fetch.mockResolvedValue(fakeResponse({
        url: 'https://example.atlassian.net/wiki/spaces/EUDP/pages/424242/Title'
      }))

      const id = await resolveShortLink('https://example.atlassian.net/wiki/x/AbCd12', AUTH)

      expect(id).toBe('424242')
      expect(global.fetch.mock.calls[0][1].redirect).toBe('follow')
    })

    it('should return null when the redirect does not land on a page', async () => {
      global.fetch.mockResolvedValue(fakeResponse({ url: 'https://example.atlassian.net/login' }))

      expect(await resolveShortLink('https://example.atlassian.net/wiki/x/AbCd12', AUTH)).toBeNull()
    })
  })
})
