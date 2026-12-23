/**
 * Read-side Confluence client.
 *
 * Mirrors the auth and endpoint conventions of `api-client.js` (Basic auth;
 * an endpoint that starts with /api/v2/ goes to the v2 REST API, any other to
 * v1) but is concerned only with reading: fetching pages, walking
 * hierarchies and searching.
 *
 * Atlassian has removed most of the v1 content API, so pages, hierarchies
 * and spaces are read through v2. CQL search and the current user stay on
 * v1, which still serves them and v2 has no equivalent for. Pages are
 * returned in the v1 content shape the CLI reads: space.key, version.when,
 * version.by.displayName, ancestors with titles, metadata.labels and
 * body.storage.
 *
 * @module @defra/delivery-info-arch-tooling/confluence/read-client
 */

const DEFAULT_BASE_URL = process.env.CONFLUENCE_URL || 'https://eaflood.atlassian.net'

// The largest page size the v2 collection endpoints accept
const V2_LIMIT = 250

/**
 * Build the Basic auth header value from credentials.
 * @param {Object} auth - Credentials
 * @param {string} auth.username - Atlassian account email
 * @param {string} auth.apiToken - Atlassian API token
 * @returns {string} Authorization header value
 */
function basicAuth ({ username, apiToken }) {
  return `Basic ${Buffer.from(`${username}:${apiToken}`).toString('base64')}`
}

/**
 * Resolve credentials from explicit options then environment.
 * @param {Object} [options] - Overrides
 * @returns {{username: string, apiToken: string}} Credentials
 * @throws {Error} When either credential is missing
 */
function resolveAuth (options = {}) {
  const username = options.username || process.env.CONFLUENCE_USERNAME || process.env.CONFLUENCE_USER_EMAIL
  const apiToken = options.apiToken || process.env.CONFLUENCE_API_TOKEN

  if (!username || !apiToken) {
    throw new Error(
      'Missing credentials. Set CONFLUENCE_USERNAME and CONFLUENCE_API_TOKEN:\n' +
      '  export CONFLUENCE_USERNAME="your-email@defra.gov.uk"\n' +
      '  export CONFLUENCE_API_TOKEN="your-api-token"\n' +
      `  (CONFLUENCE_USERNAME: ${username ? 'SET' : 'NOT SET'}, CONFLUENCE_API_TOKEN: ${apiToken ? 'SET' : 'NOT SET'})`
    )
  }
  return { username, apiToken }
}

/**
 * Create a client bound to a base URL and credentials.
 * @param {Object} [options] - Client options
 * @param {string} [options.baseUrl] - Confluence base URL, without /wiki
 * @param {string} [options.username] - Atlassian account email
 * @param {string} [options.apiToken] - Atlassian API token
 * @returns {Object} Client with request helpers
 */
function createClient (options = {}) {
  const baseUrl = (options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '').replace(/\/wiki$/, '')
  const auth = resolveAuth(options)

  /**
   * The absolute URL for an endpoint: /api/v2/... below /wiki, anything
   * else below /wiki/rest/api, and an absolute URL as it is
   * @param {string} endpoint - Endpoint or URL
   * @returns {string} URL
   */
  function urlFor (endpoint) {
    if (endpoint.startsWith('http')) return endpoint
    if (endpoint.startsWith('/api/v2/')) return `${baseUrl}/wiki${endpoint}`
    return `${baseUrl}/wiki/rest/api${endpoint}`
  }

  /**
   * Issue a GET against the Confluence REST API.
   * @param {string} endpoint - Endpoint below /wiki/rest/api, an /api/v2/ endpoint, or a URL
   * @returns {Promise<Object>} Parsed JSON body
   * @throws {Error} On non-2xx responses, with the API's own message
   */
  async function get (endpoint) {
    const url = urlFor(endpoint)
    const response = await fetch(url, {
      headers: {
        Authorization: basicAuth(auth),
        Accept: 'application/json'
      }
    })

    const text = await response.text()
    let body
    try {
      body = JSON.parse(text)
    } catch (e) {
      body = text
    }

    if (!response.ok) {
      const v2Errors = body && Array.isArray(body.errors) ? body.errors.map(e => e.title || e.code).join('; ') : ''
      const detail = (body && body.message) || v2Errors || (typeof body === 'string' ? body.slice(0, 300) : '')
      throw new Error(`${response.status} ${response.statusText} for ${url}${detail ? `\n  ${detail}` : ''}`)
    }
    return body
  }

  /**
   * Follow a paginated collection endpoint to the end. A v1 next link is
   * relative to /wiki; a v2 next link already starts with /wiki.
   * @param {string} endpoint - Endpoint, as for get
   * @param {number} [max] - Stop once this many results are collected
   * @param {Function} [keep] - Keep only the results this accepts
   * @returns {Promise<Array<Object>>} Collected results
   */
  async function getAll (endpoint, max = Infinity, keep = () => true) {
    const results = []
    let next = endpoint
    while (next && results.length < max) {
      const body = await get(next)
      results.push(...(body.results || []).filter(keep))
      const link = body._links && body._links.next
      next = link ? (link.startsWith('/wiki/') ? `${baseUrl}${link}` : `${baseUrl}/wiki${link}`) : null
    }
    return results.slice(0, max === Infinity ? undefined : max)
  }

  // Lookups shared by every page a run reads: ancestors and authors repeat
  const spaces = new Map() // space ID -> { id, key, name }
  const spaceIds = new Map() // space key -> space ID
  const nodes = new Map() // `${type}:${id}` -> { id, type, title, spaceId }
  const users = new Map() // account ID -> display name

  /**
   * A space by ID, as { id, key, name }
   * @param {string} spaceId - Space ID
   * @returns {Promise<Object>} Space
   */
  async function spaceById (spaceId) {
    if (!spaces.has(spaceId)) {
      const space = await get(`/api/v2/spaces/${encodeURIComponent(spaceId)}`)
      spaces.set(spaceId, { id: String(space.id), key: space.key, name: space.name })
    }
    return spaces.get(spaceId)
  }

  /**
   * A space's ID from its key
   * @param {string} spaceKey - Space key
   * @returns {Promise<string>} Space ID
   * @throws {Error} When no visible space has the key
   */
  async function spaceIdForKey (spaceKey) {
    if (!spaceIds.has(spaceKey)) {
      const body = await get(`/api/v2/spaces?keys=${encodeURIComponent(spaceKey)}`)
      const space = (body.results || [])[0]
      if (!space) throw new Error(`Space "${spaceKey}" not found`)
      spaces.set(String(space.id), { id: String(space.id), key: space.key, name: space.name })
      spaceIds.set(spaceKey, String(space.id))
    }
    return spaceIds.get(spaceKey)
  }

  /**
   * A page or folder's title and space, for ancestors and hierarchy roots.
   * Other content types (whiteboards, databases) are named by type and ID.
   * @param {string} id - Content ID
   * @param {string} type - Content type: page, folder, ...
   * @returns {Promise<{id: string, type: string, title: string, spaceId: string|null}>} Node
   */
  async function nodeById (id, type) {
    const key = `${type}:${id}`
    if (!nodes.has(key)) {
      let node = { id: String(id), type, title: `${type} ${id}`, spaceId: null }
      if (type === 'page' || type === 'folder') {
        const body = await get(`/api/v2/${type}s/${encodeURIComponent(id)}`)
        node = { id: String(id), type, title: body.title, spaceId: body.spaceId ? String(body.spaceId) : null }
      }
      nodes.set(key, node)
    }
    return nodes.get(key)
  }

  /**
   * A user's display name, or the account ID when it cannot be looked up.
   * v2 names authors only by account ID; the v1 user lookup still serves names.
   * @param {string} accountId - Atlassian account ID
   * @returns {Promise<string>} Display name
   */
  async function displayName (accountId) {
    if (!accountId) return ''
    if (!users.has(accountId)) {
      try {
        const user = await get(`/user?accountId=${encodeURIComponent(accountId)}`)
        users.set(accountId, user.displayName || user.publicName || accountId)
      } catch (e) {
        users.set(accountId, accountId)
      }
    }
    return users.get(accountId)
  }

  /**
   * Find whether an ID names a page or a folder, so a hierarchy can be walked
   * from either. Hierarchy commands accept both.
   * @param {string} id - Content ID
   * @returns {Promise<Object>} Node
   * @throws {Error} When the ID is neither a page nor a folder
   */
  async function rootNode (id) {
    try {
      return await nodeById(id, 'page')
    } catch (pageError) {
      if (!/^404 /.test(pageError.message)) throw pageError
      try {
        return await nodeById(id, 'folder')
      } catch (folderError) {
        throw pageError
      }
    }
  }

  /**
   * Give a listed v2 page the space and link fields a v1 listing carried
   * @param {Object} page - v2 page or hierarchy entry
   * @param {Object|null} space - Its space
   * @returns {Object} The page with space and _links.webui
   */
  function withSpace (page, space) {
    const webui = (page._links && page._links.webui) ||
      (space ? `/spaces/${space.key}/pages/${page.id}` : null)
    return {
      ...page,
      ...(space && { space: { key: space.key, name: space.name } }),
      _links: { ...(page._links || {}), ...(webui && { webui }) }
    }
  }

  /**
   * The pages beneath a page or folder, from one of the v2 hierarchy
   * endpoints. Only pages are kept: a folder has no body to read.
   * @param {string} id - Page or folder ID
   * @param {string} collection - direct-children or descendants
   * @param {number} limit - Maximum pages
   * @returns {Promise<Array<Object>>} Pages, with space and link fields
   */
  async function pagesBeneath (id, collection, limit) {
    const root = await rootNode(id)
    const space = root.spaceId ? await spaceById(root.spaceId) : null
    const pages = await getAll(
      `/api/v2/${root.type}s/${encodeURIComponent(id)}/${collection}?limit=${V2_LIMIT}`,
      limit,
      entry => entry.type === 'page'
    )
    return pages.map(page => withSpace(page, space))
  }

  return {
    baseUrl,
    get,
    getAll,

    /**
     * Fetch a single page with its storage body, in the v1 content shape.
     * @param {string} id - Page ID
     * @returns {Promise<Object>} Page object
     */
    getPage: async id => {
      const page = await get(`/api/v2/pages/${encodeURIComponent(id)}?body-format=storage&include-labels=true&include-version=true`)
      const space = page.spaceId ? await spaceById(String(page.spaceId)) : null
      const ancestry = await get(`/api/v2/pages/${encodeURIComponent(id)}/ancestors?limit=${V2_LIMIT}`)
      const ancestors = []
      for (const ancestor of ancestry.results || []) {
        const node = await nodeById(String(ancestor.id), ancestor.type)
        ancestors.push({ id: node.id, type: node.type, title: node.title })
      }
      const version = page.version || {}
      return {
        ...withSpace(page, space),
        type: 'page',
        ancestors,
        version: {
          ...version,
          when: version.createdAt,
          by: { accountId: version.authorId, displayName: await displayName(version.authorId) }
        },
        metadata: { labels: { results: (page.labels && page.labels.results) || [] } }
      }
    },

    /**
     * List the immediate child pages of a page or folder.
     * @param {string} id - Page or folder ID
     * @param {number} [limit] - Maximum children
     * @returns {Promise<Array<Object>>} Child pages
     */
    getChildren: (id, limit = 200) => pagesBeneath(id, 'direct-children', limit),

    /**
     * List every descendant page beneath a page or folder, folders included
     * in the walk but not in the result.
     * @param {string} id - Page or folder ID
     * @param {number} [limit] - Maximum descendants
     * @returns {Promise<Array<Object>>} Descendant pages
     */
    getDescendants: (id, limit = 1000) => pagesBeneath(id, 'descendants', limit),

    /**
     * List the pages in a space.
     * @param {string} spaceKey - Space key
     * @param {number} [limit] - Maximum pages
     * @returns {Promise<Array<Object>>} Pages
     */
    getSpacePages: async (spaceKey, limit = 1000) => {
      const spaceId = await spaceIdForKey(spaceKey)
      const space = await spaceById(spaceId)
      const pages = await getAll(`/api/v2/spaces/${spaceId}/pages?status=current&limit=${V2_LIMIT}`, limit)
      return pages.map(page => withSpace(page, space))
    },

    /**
     * List spaces visible to the credentials.
     * @param {number} [limit] - Maximum spaces
     * @returns {Promise<Array<Object>>} Spaces
     */
    getSpaces: (limit = 500) => getAll(`/api/v2/spaces?limit=${V2_LIMIT}`, limit),

    /**
     * Run a CQL search (v1: v2 has no CQL search).
     * @param {string} cql - CQL query
     * @param {number} [limit] - Maximum results
     * @returns {Promise<Array<Object>>} Matching content
     */
    search: (cql, limit = 50) =>
      getAll(`/content/search?cql=${encodeURIComponent(cql)}&expand=version,space&limit=50`, limit),

    /**
     * Confirm the credentials work and report the account they belong to (v1).
     * @returns {Promise<Object>} Current user
     */
    whoami: () => get('/user/current')
  }
}

/**
 * Extract a page ID from a Confluence URL, or pass through a bare ID.
 *
 * Handles `/wiki/spaces/KEY/pages/123/Title`, `?pageId=123`, `/pages/viewpage.action?pageId=123`
 * and bare numeric IDs. Short `/wiki/x/AbCd` links are resolved by the caller.
 *
 * @param {string} input - URL or ID
 * @returns {string|null} Page ID, or null when the input is a short link
 */
function parsePageId (input) {
  const value = String(input || '').trim()
  if (/^\d+$/.test(value)) return value

  const pagesPath = value.match(/\/pages\/(?:viewpage\.action\?pageId=)?(\d+)/)
  if (pagesPath) return pagesPath[1]

  const queryParam = value.match(/[?&]pageId=(\d+)/)
  if (queryParam) return queryParam[1]

  return null
}

/**
 * Resolve a short `/wiki/x/...` link to a page ID by following the redirect.
 * @param {string} url - Short URL
 * @param {Object} auth - Credentials
 * @returns {Promise<string|null>} Page ID, or null when it cannot be resolved
 */
async function resolveShortLink (url, auth) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { Authorization: basicAuth(auth) }
  })
  return parsePageId(response.url)
}

/**
 * Build the human-facing URL for a page.
 * @param {string} baseUrl - Confluence base URL
 * @param {Object} page - Page object
 * @returns {string} Page URL
 */
function pageUrl (baseUrl, page) {
  const webui = page._links && page._links.webui
  return webui ? `${baseUrl}/wiki${webui}` : `${baseUrl}/wiki/pages/viewpage.action?pageId=${page.id}`
}

module.exports = {
  createClient,
  resolveAuth,
  parsePageId,
  resolveShortLink,
  pageUrl,
  DEFAULT_BASE_URL
}
