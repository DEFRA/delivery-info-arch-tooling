/**
 * Confluence API client functions
 * @module @defra/delivery-info-arch-tooling/confluence/api-client
 */

const { getJsonResultCount, toNumeric, extractError } = require('./utils')

// Use Node.js built-in fetch (Node 18+)
let fetch
try {
  fetch = globalThis.fetch
} catch (e) {
  console.error('❌ Error: fetch is not available. Please use Node.js 18+')
  process.exit(1)
}

/**
 * Configuration (will be set by main module)
 */
let CONFIG = {
  confluenceUrl: process.env.CONFLUENCE_URL || 'https://eaflood.atlassian.net'
}

/**
 * Set configuration (called by main module)
 * @param {Object} config - Configuration object
 */
function setConfig (config) {
  CONFIG = { ...CONFIG, ...config }
}

/**
 * Space key to space ID, filled by getSpaceId
 */
const spaceIdCache = new Map()

/**
 * Empty the space ID cache (for testing)
 */
function resetCache () {
  spaceIdCache.clear()
}

/**
 * Make HTTP request to Confluence API.
 *
 * An endpoint that starts with /api/v2/ goes to the v2 REST API
 * (/wiki/api/v2/...). Any other endpoint goes to the v1 REST API
 * (/wiki/rest/api/...), which Atlassian has largely removed: v1 is kept only
 * for the calls v2 has no equivalent for (CQL search, adding labels,
 * uploading attachments, restoring archived pages).
 * @param {string} method - HTTP method
 * @param {string} endpoint - API endpoint
 * @param {Object} options - Request options
 * @returns {Promise<Object>} Response object with status, ok, body, headers
 */
async function confluenceRequest (method, endpoint, options = {}) {
  const { username, apiToken } = options.auth || {}
  const url = endpoint.startsWith('/api/v2/')
    ? `${CONFIG.confluenceUrl}/wiki${endpoint}`
    : `${CONFIG.confluenceUrl}/wiki/rest/api${endpoint}`

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Basic ${Buffer.from(`${username}:${apiToken}`).toString('base64')}`,
    ...options.headers
  }

  const fetchOptions = {
    method,
    headers
  }

  if (options.body) {
    fetchOptions.body = typeof options.body === 'string'
      ? options.body
      : JSON.stringify(options.body)
  }

  try {
    const response = await fetch(url, fetchOptions)
    const text = await response.text()
    let body

    try {
      body = JSON.parse(text)
    } catch (e) {
      body = text
    }

    return {
      status: response.status,
      ok: response.ok,
      body,
      headers: response.headers
    }
  } catch (error) {
    throw new Error(`HTTP request failed: ${error.message}`)
  }
}

/**
 * The ID of a space, which the v2 API asks for in place of its key
 * @param {string} spaceKey - Confluence space key
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<string>} Space ID
 * @throws {Error} When the space cannot be found
 */
async function getSpaceId (spaceKey, auth) {
  if (spaceIdCache.has(spaceKey)) {
    return spaceIdCache.get(spaceKey)
  }
  const response = await confluenceRequest('GET',
    `/api/v2/spaces?keys=${encodeURIComponent(spaceKey)}`,
    { auth }
  )
  const id = response.status === 200 ? response.body?.results?.[0]?.id : null
  if (!id) {
    throw new Error(`space '${spaceKey}' not found (HTTP ${response.status})`)
  }
  spaceIdCache.set(spaceKey, String(id))
  return String(id)
}

/**
 * Give a v2 page the fields callers read from a v1 content object: type,
 * and ancestors ending with the page's direct parent
 * @param {Object} page - v2 page
 * @returns {Object} The page with type and ancestors
 */
function toContentShape (page) {
  return {
    ...page,
    type: page.type || 'page',
    ancestors: page.parentId ? [{ id: String(page.parentId), type: page.parentType || 'page' }] : []
  }
}

/**
 * Pages in a space with an exact title, from the v2 API
 * @param {string} title - Page title
 * @param {string} spaceKey - Confluence space key
 * @param {Object} auth - Authentication credentials
 * @param {string} [statuses='current'] - Comma-separated page statuses to include
 * @returns {Promise<Object>} The response, its body { results } in content shape
 */
async function listPagesByTitle (title, spaceKey, auth, statuses = 'current') {
  const spaceId = await getSpaceId(spaceKey, auth)
  const response = await confluenceRequest('GET',
    `/api/v2/pages?space-id=${spaceId}&title=${encodeURIComponent(title)}&status=${statuses}&limit=50`,
    { auth }
  )
  if (response.status === 200 && Array.isArray(response.body?.results)) {
    return { ...response, body: { ...response.body, results: response.body.results.map(toContentShape) } }
  }
  return response
}

/**
 * Search pages by title using CQL (Confluence Query Language)
 * Returns JSON response with results
 * @param {string} title - Page title to search for
 * @param {string} spaceKey - Confluence space key
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<Object>} Search results
 */
async function searchPagesByTitle (title, spaceKey, auth) {
  const escapedTitle = title.replace(/"/g, '\\"')

  // Try with status filter first (current and archived)
  let cqlQuery = `space=${spaceKey} AND title="${escapedTitle}" AND (status=current OR status=archived)`
  let encodedCql = encodeURIComponent(cqlQuery)

  try {
    const response = await confluenceRequest('GET',
      `/content/search?cql=${encodedCql}&expand=version,body.storage,ancestors,metadata.labels`,
      { auth }
    )

    if (response.status === 200 && response.body && typeof response.body === 'object') {
      const resultCount = getJsonResultCount(response.body)
      if (resultCount > 0) {
        return response.body
      }
    }
  } catch (error) {
    console.error(`    🔍 CQL search with status filter failed: ${error.message}`)
  }

  // Fallback: try search without status filter
  cqlQuery = `space=${spaceKey} AND title="${escapedTitle}"`
  encodedCql = encodeURIComponent(cqlQuery)

  try {
    const response = await confluenceRequest('GET',
      `/content/search?cql=${encodedCql}&expand=version,body.storage,ancestors,metadata.labels`,
      { auth }
    )

    if (response.status === 200 && response.body && typeof response.body === 'object') {
      return response.body
    }
  } catch (error) {
    console.error(`    🔍 CQL search without status filter failed: ${error.message}`)
  }

  // Return empty results on error
  return { results: [] }
}

/**
 * Get page by title (direct lookup)
 * @param {string} title - Page title
 * @param {string} spaceKey - Confluence space key
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<Object>} Page data
 */
async function getPageByTitle (title, spaceKey, auth) {
  try {
    const response = await listPagesByTitle(title, spaceKey, auth)

    if (response.status === 200 && response.body && typeof response.body === 'object') {
      const resultCount = getJsonResultCount(response.body)
      if (resultCount > 0) {
        return response.body
      }
    }
  } catch (error) {
    console.error(`    🔍 Direct lookup failed: ${error.message}`)
  }

  // If direct lookup failed, try CQL search as fallback. CQL also finds
  // native Confluence folders, which the v2 pages endpoint does not list.
  const cqlResult = await searchPagesByTitle(title, spaceKey, auth)
  const resultCount = getJsonResultCount(cqlResult)
  if (resultCount > 0) {
    return cqlResult
  }

  // No page found
  return { results: [] }
}

/**
 * Find page by title with multiple fallback strategies
 * Returns object with { page: JSON, count: number }
 * @param {string} title - Page title
 * @param {string} spaceKey - Confluence space key
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<Object>} Object with page data and count
 */
async function findPageByTitle (title, spaceKey, auth) {
  let existingPage = null
  let resultCount = 0

  // Direct lookup first, current and archived pages alike. v2 matches the
  // title exactly, so the old fallback of listing every page in the space
  // (a v1 endpoint Atlassian has removed) is no longer needed.
  try {
    const response = await listPagesByTitle(title, spaceKey, auth, 'current,archived')

    if (response.status === 200 && response.body && typeof response.body === 'object') {
      resultCount = getJsonResultCount(response.body)
      if (resultCount > 0) {
        existingPage = response.body
        console.error(`    🔍 Direct lookup found ${resultCount} result(s)`)
      }
    } else {
      console.error(`    ⚠️  Direct lookup failed (HTTP ${response.status}): ${extractError(response.body)}`)
    }
  } catch (error) {
    console.error(`    ⚠️  Direct lookup failed: ${error.message}`)
  }

  // If direct lookup found nothing, try CQL search
  if (resultCount === 0) {
    console.error('    🔍 Trying CQL search (including archived)...')
    existingPage = await searchPagesByTitle(title, spaceKey, auth)
    resultCount = getJsonResultCount(existingPage)
    if (resultCount > 0) {
      console.error(`    🔍 CQL search found ${resultCount} result(s)`)
    }
  }

  // Ensure resultCount is numeric
  resultCount = toNumeric(resultCount)

  // Validate that existingPage is valid JSON
  if (existingPage && (!existingPage.results || !Array.isArray(existingPage.results))) {
    console.error('    ⚠️  Warning: Search returned invalid JSON, treating as no results')
    existingPage = { results: [] }
    resultCount = 0
  }

  return {
    page: existingPage || { results: [] },
    count: resultCount
  }
}

/**
 * Find the ID of the current page with an exact title, without the
 * archived-page and list-all fallbacks of findPageByTitle
 * @param {string} title - Page title
 * @param {string} spaceKey - Confluence space key
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<string|null>} Page ID, or null when no current page has the title
 * @throws {Error} When the request fails or Confluence answers with anything but 200,
 *   so callers can tell "no such page" from "could not look"
 */
async function findCurrentPageId (title, spaceKey, auth) {
  const response = await listPagesByTitle(title, spaceKey, auth)
  if (response.status !== 200 || !response.body || !Array.isArray(response.body.results)) {
    throw new Error(`page lookup failed (HTTP ${response.status})`)
  }
  return response.body.results[0]?.id || null
}

/**
 * Extract page ID from search results
 * @param {Object} searchResult - Search result object
 * @param {number} resultCount - Number of results
 * @param {string} parentId - Optional parent page ID
 * @returns {string|null} Page ID or null
 */
function extractPageIdFromResults (searchResult, resultCount, parentId = null) {
  if (!searchResult || !searchResult.results || resultCount === 0) {
    return null
  }

  if (resultCount === 1) {
    return searchResult.results[0].id || null
  }

  // Multiple results - find one matching parent if provided
  if (parentId) {
    for (const page of searchResult.results) {
      const ancestors = page.ancestors || []
      const lastAncestor = ancestors[ancestors.length - 1]
      if (lastAncestor && lastAncestor.id === parentId) {
        return page.id
      }
    }
  }

  // Return first result if no parent match or no parent specified
  return searchResult.results[0].id || null
}

module.exports = {
  setConfig,
  resetCache,
  confluenceRequest,
  getSpaceId,
  toContentShape,
  listPagesByTitle,
  searchPagesByTitle,
  getPageByTitle,
  findPageByTitle,
  findCurrentPageId,
  extractPageIdFromResults
}

