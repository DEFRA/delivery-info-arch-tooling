/**
 * Page management functions for Confluence
 * @module @defra/delivery-info-arch-tooling/confluence/page-manager
 */

const { confluenceRequest } = require('./api-client')
const { isNullOrEmpty, extractError } = require('./utils')

/**
 * Configuration (will be set by main module)
 */
let CONFIG = {
  generatedLabel: process.env.GENERATED_LABEL || 'generated',
  dryRun: false
}

/**
 * Set configuration (called by main module)
 * @param {Object} config - Configuration object
 */
function setConfig (config) {
  CONFIG = { ...CONFIG, ...config }
}

/**
 * Page appearance properties set on every page the publisher creates
 */
const FULL_WIDTH_PROPERTIES = ['content-appearance-draft', 'content-appearance-published']

/**
 * Create page payload for the Confluence v2 API: POST /api/v2/pages when
 * version is empty, else PUT /api/v2/pages/{pageId}.
 *
 * v2 takes no page properties in the payload, so the full-width appearance
 * is set after a create by setFullWidth.
 * @param {string} title - Page title
 * @param {string|Object} content - Page content
 * @param {string} parentId - Parent page or folder ID
 * @param {string} version - Page version (for updates)
 * @param {string} spaceId - Confluence space ID (for creates), from apiClient.getSpaceId
 * @param {boolean} useAtlasFormat - Use Atlas Document Format
 * @param {boolean} [reparent=false] - On an update, move the page under parentId
 * @param {string} [pageId] - The page's ID (for updates)
 * @returns {Object} API payload
 */
function createPagePayload (title, content, parentId, version, spaceId, useAtlasFormat, reparent = false, pageId = null) {
  const basePayload = {
    status: 'current',
    title
  }

  if (version) {
    // Update payload
    if (pageId) {
      basePayload.id = String(pageId)
    }
    basePayload.version = { number: parseInt(version, 10) }
    if (reparent && parentId && !isNullOrEmpty(parentId)) {
      basePayload.parentId = String(parentId)
    }
  } else {
    // Create payload
    basePayload.spaceId = String(spaceId)
    if (parentId && !isNullOrEmpty(parentId)) {
      basePayload.parentId = String(parentId)
    }
  }

  if (useAtlasFormat) {
    // Parse content if it's a string (should be JSON)
    let atlasDoc
    if (typeof content === 'string') {
      try {
        atlasDoc = JSON.parse(content)
      } catch (e) {
        atlasDoc = content // Use as-is if not JSON
      }
    } else {
      atlasDoc = content
    }

    basePayload.body = {
      representation: 'atlas_doc_format',
      value: typeof atlasDoc === 'string' ? atlasDoc : JSON.stringify(atlasDoc)
    }
  } else {
    // Storage format
    basePayload.body = {
      representation: 'storage',
      value: content
    }
  }

  return basePayload
}

/**
 * Show a page at full width, as the v1 payload's metadata.properties did.
 * Called after a create; a failure is reported and does not stop the publish.
 * @param {string} pageId - Page ID
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<boolean>} True if every property was set
 */
async function setFullWidth (pageId, auth) {
  let allSet = true
  for (const key of FULL_WIDTH_PROPERTIES) {
    try {
      const response = await confluenceRequest('POST',
        `/api/v2/pages/${pageId}/properties`,
        { auth, body: { key, value: 'full-width' } }
      )
      if (response.status !== 200 && response.status !== 201) {
        console.error(`    ⚠️  Warning: Could not set '${key}' to full width (HTTP ${response.status}): ${extractError(response.body)}`)
        allSet = false
      }
    } catch (error) {
      console.error(`    ⚠️  Warning: Could not set '${key}' to full width: ${error.message}`)
      allSet = false
    }
  }
  return allSet
}

/**
 * Check if a page has a specific label
 * @param {string} pageId - Page ID
 * @param {string} labelName - Label name
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<boolean>} True if page has label
 */
async function hasLabel (pageId, labelName, auth) {
  try {
    const response = await confluenceRequest('GET',
      `/api/v2/pages/${pageId}/labels?limit=100`,
      { auth }
    )

    if (response.status === 200 && response.body && response.body.results) {
      return response.body.results.some(label => label.name === labelName)
    }
  } catch (error) {
    // Error checking labels - assume no label
  }

  return false
}

/**
 * Check if a page is safe to update (has "generated" label or doesn't exist)
 * @param {string} pageId - Page ID
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<boolean>} True if safe to update
 */
async function isPageSafeToUpdate (pageId, auth) {
  const generatedLabel = CONFIG.generatedLabel

  // Check if page has the generated label
  if (await hasLabel(pageId, generatedLabel, auth)) {
    return true // Safe to update - it's a generated page
  }

  // Check if page has protected labels (manual, protected)
  const protectedLabels = (process.env.PROTECTED_LABELS || 'manual,protected').split(',').map(l => l.trim())
  for (const label of protectedLabels) {
    if (await hasLabel(pageId, label, auth)) {
      return false // Protected - has manual/protected label
    }
  }

  // If page exists but has no generated label and no protected labels, it's an existing manual page
  // We should NOT update it by default (safer)
  return false // Not safe to update - existing page without generated label
}

/**
 * Add a label to a Confluence page
 * @param {string} pageId - Page ID
 * @param {string} labelName - Label name
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<boolean>} True if label was added
 */
async function addLabelToPage (pageId, labelName, auth) {
  // Check if label already exists
  if (await hasLabel(pageId, labelName, auth)) {
    return true // Label already exists
  }

  if (CONFIG.dryRun) {
    console.error(`    🧪 Dry run: would add label '${labelName}' to page ${pageId}`)
    return true
  }

  // Add label via the v1 REST API: v2 can list labels but not add them
  const payload = { name: labelName }

  try {
    const response = await confluenceRequest('POST',
      `/content/${pageId}/label`,
      {
        auth,
        body: payload
      }
    )

    if (response.status === 200 || response.status === 201) {
      console.error(`    → Added label '${labelName}' to page`)
      return true
    } else {
      console.error(`    ⚠️  Warning: Failed to add label '${labelName}' (HTTP ${response.status})`)
      return false
    }
  } catch (error) {
    console.error(`    ⚠️  Warning: Failed to add label '${labelName}': ${error.message}`)
    return false
  }
}

/**
 * Handle archived/trashed page restoration or deletion
 * Returns: { usable: boolean, pageId: string, title: string }
 * @param {string} pageId - Page ID
 * @param {string} pageStatus - Current page status
 * @param {string} title - Page title
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<Object>} Result object
 */
async function handlePageStatus (pageId, pageStatus, title, auth) {
  if (pageStatus !== 'archived' && pageStatus !== 'trashed') {
    return { usable: true, pageId, title }
  }

  if (pageStatus === 'archived') {
    if (CONFIG.dryRun) {
      console.error(`    🧪 Dry run: would restore archived page: ${title}`)
      return { usable: true, pageId, title }
    }

    // Try to restore archived page (v1: v2 has no restore endpoint)
    try {
      const response = await confluenceRequest('POST',
        `/content/${pageId}/restore`,
        { auth }
      )

      if (response.status === 200) {
        console.error(`    ✅ Restored archived page: ${title}`)
        return { usable: true, pageId, title }
      }
    } catch (error) {
      console.error(`    ⚠️  Warning: Could not restore page: ${error.message}`)
    }
  }

  if (pageStatus === 'trashed') {
    if (CONFIG.dryRun) {
      console.error(`    🧪 Dry run: would permanently delete trashed page: ${title}`)
      return { usable: false, pageId: null, title: `${title} [NEW]` }
    }

    // Try to delete trashed page permanently
    try {
      const response = await confluenceRequest('DELETE',
        `/api/v2/pages/${pageId}?purge=true`,
        { auth }
      )

      if (response.status === 204 || response.status === 200) {
        console.error(`    ✅ Deleted trashed page: ${title}`)
        return { usable: false, pageId: null, title: `${title} [NEW]` }
      }
    } catch (error) {
      if (error.message.includes('403')) {
        console.error('    ❌ Cannot delete page (HTTP 403 - no delete permission)')
        return { usable: false, pageId: null, title: `${title} [NEW]` }
      }
      console.error(`    ⚠️  Warning: Could not delete page: ${error.message}`)
    }
  }

  // If we can't restore/delete, suggest new title
  return { usable: false, pageId: null, title: `${title} [NEW]` }
}

/**
 * Handle HTTP 403 permission errors during update
 * @param {string} existingId - Existing page ID
 * @param {string} title - Page title
 * @param {Object} auth - Authentication credentials
 * @returns {Promise<Object>} Result object
 */
async function handle403Error (existingId, title, auth) {
  // Try to delete the page first
  try {
    const response = await confluenceRequest('DELETE',
      `/api/v2/pages/${existingId}?purge=true`,
      { auth }
    )

    if (response.status === 204 || response.status === 200) {
      console.error(`    ✅ Deleted page to allow recreation: ${title}`)
      return { canContinue: true, pageId: null }
    }
  } catch (error) {
    // Continue to check delete permission
  }

  // Check if we can delete
  try {
    const response = await confluenceRequest('DELETE',
      `/api/v2/pages/${existingId}`,
      { auth }
    )

    if (response.status === 204 || response.status === 200) {
      return { canContinue: true, pageId: null }
    }
  } catch (error) {
    if (error.message.includes('403')) {
      console.error('    ❌ Cannot delete page (HTTP 403 - no delete permission)')
      console.error(`    ⚠️  ERROR: Cannot update or delete existing page '${title}' (ID: ${existingId})`)
      console.error('    → Your account does not have edit/delete permissions for this page')
      return { canContinue: false, pageId: existingId }
    }
  }

  return { canContinue: false, pageId: existingId }
}

module.exports = {
  setConfig,
  createPagePayload,
  setFullWidth,
  hasLabel,
  isPageSafeToUpdate,
  addLabelToPage,
  handlePageStatus,
  handle403Error
}
