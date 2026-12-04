/** Brands that support per-piece Unique Serial Numbers (USN). */
export const USN_BRANDS = ['longines', 'rado', 'tissot']

/** Mirror of backend USN_MANDATORY — keep in sync when flipping mandatory. */
export const USN_MANDATORY = false

export function isUsnBrand(brand) {
  return USN_BRANDS.includes(String(brand || '').trim().toLowerCase())
}

export function normalizeUsnList(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    const usn = String(raw || '').trim()
    if (!usn) continue
    const key = usn.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(usn)
  }
  return out
}
