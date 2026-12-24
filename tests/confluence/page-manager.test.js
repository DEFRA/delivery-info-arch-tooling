/**
 * Unit tests for confluence/lib/page-manager.js
 */

// Mock dependencies
const { confluenceRequest } = require('../../lib/confluence/lib/api-client')
jest.mock('../../lib/confluence/lib/api-client', () => ({
  confluenceRequest: jest.fn(),
  setConfig: jest.fn()
}))

const {
  setConfig,
  createPagePayload,
  setFullWidth,
  hasLabel,
  isPageSafeToUpdate,
  addLabelToPage,
  handlePageStatus
} = require('../../lib/confluence/lib/page-manager')

describe('page-manager', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    setConfig({ generatedLabel: 'generated', dryRun: false })
  })

  describe('setConfig', () => {
    it('should update configuration', () => {
      setConfig({ generatedLabel: 'custom-label' })
      // Config is tested via other functions
      expect(true).toBe(true)
    })
  })

  describe('createPagePayload', () => {
    it('should create payload for new page with Atlas format', () => {
      const atlasDoc = {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Content' }] }]
      }

      const payload = createPagePayload(
        'Test Page',
        atlasDoc,
        'parent123',
        null,
        '98765',
        true
      )

      expect(payload).toEqual({
        status: 'current',
        title: 'Test Page',
        spaceId: '98765',
        parentId: 'parent123',
        body: { representation: 'atlas_doc_format', value: JSON.stringify(atlasDoc) }
      })
    })

    it('should create payload for new page with storage format', () => {
      const content = '<h1>Title</h1><p>Content</p>'

      const payload = createPagePayload(
        'Test Page',
        content,
        'parent123',
        null,
        '98765',
        false
      )

      expect(payload.body).toEqual({ representation: 'storage', value: content })
    })

    it('should create update payload with version and page ID', () => {
      const content = { type: 'doc', content: [] }

      const payload = createPagePayload(
        'Test Page',
        content,
        null,
        5,
        null,
        true,
        false,
        'page123'
      )

      expect(payload.id).toBe('page123')
      expect(payload.status).toBe('current')
      expect(payload.version).toEqual({ number: 5 })
      expect(payload.spaceId).toBeUndefined()
      expect(payload.parentId).toBeUndefined()
    })

    it('keeps the parent out of an update payload unless asked to reparent', () => {
      const payload = createPagePayload('Test Page', { type: 'doc', content: [] }, 'parent123', 5, null, true, false, 'page123')

      expect(payload.parentId).toBeUndefined()
    })

    it('moves the page under the parent on an update when asked to reparent', () => {
      const payload = createPagePayload('Test Page', { type: 'doc', content: [] }, 'parent123', 5, null, true, true, 'page123')

      expect(payload.version).toEqual({ number: 5 })
      expect(payload.parentId).toBe('parent123')
    })

    it('should handle string Atlas document', () => {
      const atlasJson = JSON.stringify({
        type: 'doc',
        content: []
      })

      const payload = createPagePayload(
        'Test Page',
        atlasJson,
        null,
        null,
        'TEST',
        true
      )

      expect(payload.body.value).toBe(atlasJson)
    })

    it('should omit parent if null or empty', () => {
      const payload1 = createPagePayload('Test', 'content', null, null, '98765', false)
      const payload2 = createPagePayload('Test', 'content', '', null, '98765', false)

      expect(payload1.parentId).toBeUndefined()
      expect(payload2.parentId).toBeUndefined()
    })
  })

  describe('setFullWidth', () => {
    it('sets both appearance properties to full width through the v2 API', async () => {
      confluenceRequest.mockResolvedValue({ status: 200, body: {} })

      expect(await setFullWidth('page123', { username: 'user', apiToken: 'token' })).toBe(true)

      expect(confluenceRequest).toHaveBeenCalledWith('POST', '/api/v2/pages/page123/properties',
        expect.objectContaining({ body: { key: 'content-appearance-draft', value: 'full-width' } }))
      expect(confluenceRequest).toHaveBeenCalledWith('POST', '/api/v2/pages/page123/properties',
        expect.objectContaining({ body: { key: 'content-appearance-published', value: 'full-width' } }))
    })

    it('reports a refused property without throwing', async () => {
      confluenceRequest.mockResolvedValue({ status: 400, body: { errors: [{ title: 'value: must not be null' }] } })

      expect(await setFullWidth('page123', { username: 'user', apiToken: 'token' })).toBe(false)
    })
  })

  describe('hasLabel', () => {
    it('should return true if page has label', async () => {
      confluenceRequest.mockResolvedValueOnce({
        status: 200,
        body: {
          results: [
            { name: 'generated' },
            { name: 'other' }
          ]
        }
      })

      const result = await hasLabel('page123', 'generated', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(true)
      expect(confluenceRequest).toHaveBeenCalledWith(
        'GET',
        '/api/v2/pages/page123/labels?limit=100',
        expect.any(Object)
      )
    })

    it('should return false if page does not have label', async () => {
      confluenceRequest.mockResolvedValueOnce({
        status: 200,
        body: {
          results: [
            { name: 'other' }
          ]
        }
      })

      const result = await hasLabel('page123', 'generated', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(false)
    })

    it('should return false on error', async () => {
      confluenceRequest.mockResolvedValueOnce({
        status: 500,
        body: null
      })

      const result = await hasLabel('page123', 'generated', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(false)
    })

    it('should return false if results is missing', async () => {
      confluenceRequest.mockResolvedValueOnce({
        status: 200,
        body: {}
      })

      const result = await hasLabel('page123', 'generated', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(false)
    })
  })

  describe('isPageSafeToUpdate', () => {
    it('should return true if page has generated label', async () => {
      confluenceRequest.mockResolvedValue({
        status: 200,
        body: {
          results: [{ name: 'generated' }]
        }
      })

      const result = await isPageSafeToUpdate('page123', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(true)
    })

    it('should return false if page has protected label', async () => {
      // First call: check for generated label (not found)
      confluenceRequest.mockResolvedValueOnce({
        status: 200,
        body: { results: [] }
      })
      // Second call: check for protected label (found)
      confluenceRequest.mockResolvedValueOnce({
        status: 200,
        body: { results: [{ name: 'manual' }] }
      })

      const result = await isPageSafeToUpdate('page123', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(false)
    })

    it('should return false if page has no labels', async () => {
      confluenceRequest.mockResolvedValue({
        status: 200,
        body: { results: [] }
      })

      const result = await isPageSafeToUpdate('page123', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(false)
    })
  })

  describe('addLabelToPage', () => {
    it('should add label if not present', async () => {
      // First call: check if label exists (false)
      confluenceRequest.mockResolvedValueOnce({
        status: 200,
        body: { results: [] }
      })
      // Second call: add label (success)
      confluenceRequest.mockResolvedValueOnce({
        status: 201,
        body: { name: 'generated' }
      })

      const result = await addLabelToPage('page123', 'generated', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(true)
      expect(confluenceRequest).toHaveBeenCalledWith(
        'POST',
        '/content/page123/label',
        expect.objectContaining({
          body: { name: 'generated' }
        })
      )
    })

    it('should return true if label already exists', async () => {
      confluenceRequest.mockResolvedValueOnce({
        status: 200,
        body: { results: [{ name: 'generated' }] }
      })

      const result = await addLabelToPage('page123', 'generated', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(true)
      // Should not call POST
      expect(confluenceRequest).toHaveBeenCalledTimes(1)
    })

    it('should return false on error', async () => {
      confluenceRequest
        .mockResolvedValueOnce({
          status: 200,
          body: { results: [] }
        })
        .mockResolvedValueOnce({
          status: 500,
          body: { error: 'Failed' }
        })

      const result = await addLabelToPage('page123', 'generated', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(false)
    })

    it('should not add label during dry run', async () => {
      setConfig({ generatedLabel: 'generated', dryRun: true })
      confluenceRequest.mockResolvedValueOnce({
        status: 200,
        body: { results: [] }
      })

      const result = await addLabelToPage('page123', 'generated', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toBe(true)
      expect(confluenceRequest).toHaveBeenCalledTimes(1)
    })
  })

  describe('handlePageStatus', () => {
    it('should return usable for current page', async () => {
      const result = await handlePageStatus('page123', 'current', 'Test Page', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.usable).toBe(true)
      expect(result.pageId).toBe('page123')
      expect(result.title).toBe('Test Page')
    })

    it('should restore archived page', async () => {
      confluenceRequest.mockResolvedValueOnce({
        status: 200,
        body: { id: 'page123', status: 'current' }
      })

      const result = await handlePageStatus('page123', 'archived', 'Test Page', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.usable).toBe(true)
      expect(confluenceRequest).toHaveBeenCalledWith(
        'POST',
        '/content/page123/restore',
        expect.any(Object)
      )
    })

    it('should delete trashed page', async () => {
      confluenceRequest.mockResolvedValueOnce({
        status: 204
      })

      const result = await handlePageStatus('page123', 'trashed', 'Test Page', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.usable).toBe(false)
      expect(confluenceRequest).toHaveBeenCalledWith(
        'DELETE',
        '/api/v2/pages/page123?purge=true',
        expect.any(Object)
      )
    })

    it('should not restore archived pages during dry run', async () => {
      setConfig({ generatedLabel: 'generated', dryRun: true })

      const result = await handlePageStatus('page123', 'archived', 'Test Page', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toEqual({ usable: true, pageId: 'page123', title: 'Test Page' })
      expect(confluenceRequest).not.toHaveBeenCalled()
    })

    it('should not delete trashed pages during dry run', async () => {
      setConfig({ generatedLabel: 'generated', dryRun: true })

      const result = await handlePageStatus('page123', 'trashed', 'Test Page', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result).toEqual({ usable: false, pageId: null, title: 'Test Page [NEW]' })
      expect(confluenceRequest).not.toHaveBeenCalled()
    })

    it('should handle restore failure', async () => {
      confluenceRequest.mockResolvedValueOnce({
        status: 500,
        body: { error: 'Restore failed' }
      })

      const result = await handlePageStatus('page123', 'archived', 'Test Page', {
        username: 'user',
        apiToken: 'token'
      })

      expect(result.usable).toBe(false)
    })
  })
})
