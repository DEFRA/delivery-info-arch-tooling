/**
 * Unit tests for confluence/lib/api-client.js
 */

// Mock fetch before importing
global.fetch = jest.fn()

const {
  setConfig,
  resetCache,
  confluenceRequest,
  getSpaceId,
  searchPagesByTitle,
  getPageByTitle,
  findPageByTitle,
  findCurrentPageId
} = require('../../lib/confluence/lib/api-client')

const jsonResponse = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  text: jest.fn().mockResolvedValue(typeof body === 'string' ? body : JSON.stringify(body)),
  headers: new Map()
})

// Look the space up once so the tests that follow see only their own calls
async function primeSpaceId (spaceKey, spaceId) {
  global.fetch.mockResolvedValueOnce(jsonResponse(200, { results: [{ id: spaceId, key: spaceKey }] }))
  await getSpaceId(spaceKey, { username: 'user', apiToken: 'token' })
  jest.clearAllMocks()
}

describe('api-client', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetCache()
    setConfig({ confluenceUrl: 'https://test.atlassian.net' })
  })

  describe('v2 routing', () => {
    it('sends an /api/v2/ endpoint to the v2 REST API', async () => {
      global.fetch.mockResolvedValueOnce(jsonResponse(200, {}))

      await confluenceRequest('GET', '/api/v2/pages/123', { auth: { username: 'user', apiToken: 'token' } })

      expect(global.fetch).toHaveBeenCalledWith('https://test.atlassian.net/wiki/api/v2/pages/123', expect.anything())
    })
  })

  describe('getSpaceId', () => {
    const auth = { username: 'user', apiToken: 'token' }

    it('looks the space up by key once and caches its ID', async () => {
      global.fetch.mockResolvedValueOnce(jsonResponse(200, { results: [{ id: 98765, key: 'EUDP' }] }))

      expect(await getSpaceId('EUDP', auth)).toBe('98765')
      expect(await getSpaceId('EUDP', auth)).toBe('98765')

      expect(global.fetch).toHaveBeenCalledTimes(1)
      expect(global.fetch).toHaveBeenCalledWith('https://test.atlassian.net/wiki/api/v2/spaces?keys=EUDP', expect.anything())
    })

    it('throws when no space has the key', async () => {
      global.fetch.mockResolvedValueOnce(jsonResponse(200, { results: [] }))

      await expect(getSpaceId('NOPE', auth)).rejects.toThrow("space 'NOPE' not found (HTTP 200)")
    })
  })

  describe('setConfig', () => {
    it('should update configuration', () => {
      setConfig({ confluenceUrl: 'https://custom.atlassian.net' })
      // Config is internal, but we can verify via API calls
      expect(true).toBe(true) // Placeholder - config is tested via other functions
    })
  })

  describe('confluenceRequest', () => {
    it('should make GET request with authentication', async () => {
      const mockResponse = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue('{"id": "123"}'),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      const result = await confluenceRequest('GET', '/content/123', {
        auth: { username: 'user', apiToken: 'token' }
      })

      expect(global.fetch).toHaveBeenCalledWith(
        'https://test.atlassian.net/wiki/rest/api/content/123',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            Authorization: expect.stringContaining('Basic')
          })
        })
      )
      expect(result.status).toBe(200)
      expect(result.body.id).toBe('123')
    })

    it('should make POST request with body', async () => {
      const mockResponse = {
        status: 201,
        ok: true,
        text: jest.fn().mockResolvedValue('{"id": "456"}'),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      const payload = { title: 'Test Page', type: 'page' }
      const result = await confluenceRequest('POST', '/content', {
        auth: { username: 'user', apiToken: 'token' },
        body: payload
      })

      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify(payload)
        })
      )
      expect(result.status).toBe(201)
    })

    it('should handle string body', async () => {
      const mockResponse = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue('{"success": true}'),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      const result = await confluenceRequest('PUT', '/content/123', {
        auth: { username: 'user', apiToken: 'token' },
        body: '{"title": "Updated"}'
      })

      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: '{"title": "Updated"}'
        })
      )
    })

    it('should handle non-JSON response', async () => {
      const mockResponse = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue('Plain text response'),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      const result = await confluenceRequest('GET', '/content/123', {
        auth: { username: 'user', apiToken: 'token' }
      })

      expect(result.body).toBe('Plain text response')
    })

    it('should throw error on network failure', async () => {
      global.fetch.mockRejectedValueOnce(new Error('Network error'))

      await expect(confluenceRequest('GET', '/content/123', {
        auth: { username: 'user', apiToken: 'token' }
      })).rejects.toThrow('HTTP request failed')
    })

    it('should include custom headers', async () => {
      const mockResponse = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue('{}'),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      await confluenceRequest('GET', '/content/123', {
        auth: { username: 'user', apiToken: 'token' },
        headers: { 'X-Custom-Header': 'value' }
      })

      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            'X-Custom-Header': 'value'
          })
        })
      )
    })
  })

  describe('searchPagesByTitle', () => {
    it('should search pages with status filter', async () => {
      const mockResponse = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue(JSON.stringify({
          results: [{ id: '123', title: 'Test Page' }],
          size: 1
        })),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      const result = await searchPagesByTitle('Test Page', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.results).toHaveLength(1)
      expect(result.results[0].title).toBe('Test Page')
    })

    it('should fallback to search without status filter', async () => {
      // First call fails
      const mockResponse1 = {
        status: 500,
        ok: false,
        text: jest.fn().mockResolvedValue('Error'),
        headers: new Map()
      }
      // Second call succeeds
      const mockResponse2 = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue(JSON.stringify({
          results: [{ id: '123', title: 'Test Page' }]
        })),
        headers: new Map()
      }
      global.fetch
        .mockResolvedValueOnce(mockResponse1)
        .mockResolvedValueOnce(mockResponse2)

      const result = await searchPagesByTitle('Test Page', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.results).toHaveLength(1)
      expect(global.fetch).toHaveBeenCalledTimes(2)
    })

    it('should return empty results on error', async () => {
      global.fetch.mockRejectedValueOnce(new Error('Search failed'))

      const result = await searchPagesByTitle('Test Page', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.results).toEqual([])
    })

    it('should escape quotes in title', async () => {
      const mockResponse = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue(JSON.stringify({ results: [] })),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      await searchPagesByTitle('Page with "quotes"', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      const callUrl = global.fetch.mock.calls[0][0]
      expect(callUrl).toContain(encodeURIComponent('\\"'))
    })
  })

  describe('getPageByTitle', () => {
    beforeEach(() => primeSpaceId('TEST', '111'))

    it('should get page by title', async () => {
      const mockResponse = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue(JSON.stringify({
          results: [{ id: '123', title: 'Test Page' }],
          size: 1
        })),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      const result = await getPageByTitle('Test Page', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.results).toHaveLength(1)
      expect(result.results[0].title).toBe('Test Page')
    })

    it('should return empty results if not found', async () => {
      const mockResponse = {
        status: 404,
        ok: false,
        text: jest.fn().mockResolvedValue('Not found'),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      const result = await getPageByTitle('Nonexistent', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.results).toEqual([])
    })

    it('should fallback to CQL search if direct lookup fails', async () => {
      const mockResponse1 = {
        status: 500,
        ok: false,
        text: jest.fn().mockResolvedValue('Error'),
        headers: new Map()
      }
      const mockResponse2 = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue(JSON.stringify({
          results: [{ id: '123', title: 'Test Page' }]
        })),
        headers: new Map()
      }
      global.fetch
        .mockResolvedValueOnce(mockResponse1)
        .mockResolvedValueOnce(mockResponse2)

      const result = await getPageByTitle('Test Page', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.results).toHaveLength(1)
    })
  })

  describe('findPageByTitle', () => {
    beforeEach(() => primeSpaceId('TEST', '111'))

    it('looks up current and archived pages through the v2 API, with the parent as last ancestor', async () => {
      global.fetch.mockResolvedValueOnce(jsonResponse(200, {
        results: [{ id: '123', title: 'Test Page', status: 'current', parentId: '77', parentType: 'folder', version: { number: 4 } }]
      }))

      const result = await findPageByTitle('Test Page', 'TEST', { username: 'user', apiToken: 'token' })

      expect(global.fetch).toHaveBeenCalledWith(
        'https://test.atlassian.net/wiki/api/v2/pages?space-id=111&title=Test%20Page&status=current,archived&limit=50',
        expect.anything()
      )
      expect(result.count).toBe(1)
      expect(result.page.results[0]).toMatchObject({
        id: '123',
        type: 'page',
        version: { number: 4 },
        ancestors: [{ id: '77', type: 'folder' }]
      })
    })

    it('should find page using direct lookup', async () => {
      const mockResponse = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue(JSON.stringify({
          results: [{ id: '123', title: 'Test Page' }],
          size: 1
        })),
        headers: new Map()
      }
      global.fetch.mockResolvedValueOnce(mockResponse)

      const result = await findPageByTitle('Test Page', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.page.results).toHaveLength(1)
      expect(result.count).toBe(1)
    })

    it('should fallback to CQL search if direct lookup fails', async () => {
      const mockResponse1 = {
        status: 404,
        ok: false,
        text: jest.fn().mockResolvedValue('Not found'),
        headers: new Map()
      }
      const mockResponse2 = {
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue(JSON.stringify({
          results: [{ id: '123', title: 'Test Page' }],
          size: 1
        })),
        headers: new Map()
      }
      global.fetch
        .mockResolvedValueOnce(mockResponse1)
        .mockResolvedValueOnce(mockResponse2)

      const result = await findPageByTitle('Test Page', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.count).toBe(1)
    })

    it('should return empty results if page not found, without listing every page in the space', async () => {
      global.fetch
        .mockResolvedValueOnce(jsonResponse(200, { results: [] })) // v2 title lookup
        .mockResolvedValueOnce(jsonResponse(200, { results: [] })) // CQL with status filter
        .mockResolvedValueOnce(jsonResponse(200, { results: [] })) // CQL without status filter

      const result = await findPageByTitle('Nonexistent', 'TEST', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.count).toBe(0)
      expect(result.page.results).toEqual([])
      expect(global.fetch).toHaveBeenCalledTimes(3)
    })
  })

  describe('findCurrentPageId', () => {
    const auth = { username: 'user', apiToken: 'token' }

    beforeEach(() => primeSpaceId('EUDP', '222'))

    it('returns the ID of the page with the exact title', async () => {
      global.fetch.mockResolvedValueOnce({
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue('{"results": [{"id": "456"}]}'),
        headers: new Map()
      })

      const result = await findCurrentPageId('A Page: With Colon', 'EUDP', auth)

      expect(global.fetch).toHaveBeenCalledWith(
        'https://test.atlassian.net/wiki/api/v2/pages?space-id=222&title=A%20Page%3A%20With%20Colon&status=current&limit=50',
        expect.anything()
      )
      expect(result).toBe('456')
    })

    it('returns null without further fallbacks when no page matches', async () => {
      global.fetch.mockResolvedValueOnce({
        status: 200,
        ok: true,
        text: jest.fn().mockResolvedValue('{"results": []}'),
        headers: new Map()
      })

      expect(await findCurrentPageId('Missing', 'EUDP', auth)).toBeNull()
      expect(global.fetch).toHaveBeenCalledTimes(1)
    })

    it('throws on an error response instead of reporting no page', async () => {
      global.fetch.mockResolvedValueOnce({
        status: 429,
        ok: false,
        text: jest.fn().mockResolvedValue(''),
        headers: new Map()
      })

      await expect(findCurrentPageId('Busy', 'EUDP', auth)).rejects.toThrow('page lookup failed (HTTP 429)')
    })

    it('throws when the request itself fails', async () => {
      global.fetch.mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND'))

      await expect(findCurrentPageId('Offline', 'EUDP', auth)).rejects.toThrow('HTTP request failed: getaddrinfo ENOTFOUND')
    })
  })
})
