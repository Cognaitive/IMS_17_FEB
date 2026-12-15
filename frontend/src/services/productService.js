import api from './api'

export const getProducts = async (params = {}) => {
  const response = await api.get('/products', { params })
  return response.data
}

export const getProduct = async (id) => {
  const response = await api.get(`/products/${id}`)
  return response.data
}

export const createProduct = async (productData) => {
  const response = await api.post('/products', productData)
  return response.data
}

export const updateProduct = async (id, productData) => {
  const response = await api.put(`/products/${id}`, productData)
  return response.data
}

// Optimized partial update - only send changed fields
export const patchProduct = async (id, partialData) => {
  const response = await api.patch(`/products/${id}`, partialData)
  return response.data
}

export const deleteProduct = async (id) => {
  const response = await api.delete(`/products/${id}`)
  return response.data
}

export const patchProductsBulk = async (data) => {
  const response = await api.patch('/products/bulk/update', data)
  return response.data
}

export const deleteProductsBulk = async (data) => {
  const response = await api.post('/products/bulk/delete', data)
  return response.data
}

export const getBrands = async () => {
  const response = await api.get('/products/brands/list')
  return response.data
}

/** Sold USN history for a product (Longines / Rado / Tissot). */
export const getProductUsnSales = async (id, params = {}) => {
  const response = await api.get(`/products/${id}/usn-sales`, { params })
  return response.data
}

/** Acquisition dates for USNs on a product. */
export const getProductUsnAcquisitions = async (id, params = {}) => {
  const response = await api.get(`/products/${id}/usn-acquisitions`, { params })
  return response.data
}

/** Mark USNs sold on a product (walk-in / IMS). */
export const markProductUsnsSold = async (id, { usns, soldAt, note } = {}) => {
  const response = await api.post(`/products/${id}/usn-sales`, { usns, soldAt, note })
  return response.data
}

/**
 * Mark sold by SKU: { sku, usn } | { items: [{sku,usn}] } | { bulkText }.
 * Optional soldAt (ISO). Default = now / sold today.
 */
export const markUsnsSoldBySku = async (payload) => {
  const response = await api.post('/products/usn-sales/mark', payload)
  return response.data
}

/** Listing authorship audit — who entered / who last updated. */
export const getListingAudit = async (params = {}) => {
  const response = await api.get('/products/listing-audit', { params })
  return response.data
}

/** Pull Balmain enrichment into a product (staff-wins fill-empty). */
export const pullBalmainEnrichment = async (id, options = {}) => {
  const response = await api.post(`/products/${id}/enrich/balmain`, options)
  return response.data
}

/** Pull Titan enrichment into a product (staff-wins fill-empty). */
export const pullTitanEnrichment = async (id, options = {}) => {
  const response = await api.post(`/products/${id}/enrich/titan`, options)
  return response.data
}

/** Pull Timex enrichment into a product (staff-wins fill-empty). */
export const pullTimexEnrichment = async (id, options = {}) => {
  const response = await api.post(`/products/${id}/enrich/timex`, options)
  return response.data
}

/**
 * Hard client budget so bulk Get details cannot hang forever on slow scrapes.
 * Longines official PDP allows ~28s/fetch and ~40s overall server budget — keep
 * the axios ceiling above that (+ gallery probe) without removing fail-fast.
 */
export const ENRICH_REQUEST_TIMEOUT_MS = 55000

/**
 * Pull enrichment by product brand (Balmain / Titan / Timex / Tissot / Fossil / Casio / Seiko / Longines / Rado / Emporio Armani).
 * Prefer this for the unified "Get details" button.
 */
export const pullProductEnrichment = async (id, options = {}) => {
  const { timeoutMs = ENRICH_REQUEST_TIMEOUT_MS, ...body } = options
  const response = await api.post(`/products/${id}/enrich`, body, {
    timeout: timeoutMs,
  })
  return response.data
}

/** Approve & go live — sets isPublished=true immediately (IMS staff+; sold-out OK). */
export const publishProduct = async (id, options = {}) => {
  const body = {}
  if (options.confirmPriceAnomaly) body.confirmPriceAnomaly = true
  const response = await api.post(`/products/${id}/publish`, body)
  return response.data
}

/**
 * Reject enrichment — clears photos + scraped title/description/specs/SEO.
 * Keeps staff listing (brand/sku/price/inventory/category). Does not delete.
 */
export const rejectProductEnrichment = async (id) => {
  const response = await api.post(`/products/${id}/reject`)
  return response.data
}

/**
 * Staff mismatch copilot — pull competitor PDP (Tata/JIT/Helios/Myntra/…) and
 * propose/apply images (+ title/price if present). Pass confirm:true for
 * published listings after staff confirms the proposal.
 */
export const reportProductMismatch = async (
  id,
  { url, note, confirm, reportId } = {}
) => {
  const body = { url, note }
  if (confirm) body.confirm = true
  if (reportId) body.reportId = reportId
  const response = await api.post(`/products/${id}/mismatch-report`, body)
  return response.data
}
