/**
 * Retry product create/patch when API soft-flags brand↔SKU mismatch
 * (e.g. TW* filed as Titan). Compose with saveWithInventoryGuard.
 */

export async function saveWithBrandSkuGuard(saveFn, payload) {
  try {
    return await saveFn(payload)
  } catch (err) {
    const data = err.response?.data
    const code = data?.code
    const needsConfirm =
      code === 'BRAND_SKU_ANOMALY_CONFIRM' ||
      (data?.data?.requiresConfirmation &&
        data?.data?.anomaly?.kind === 'brand_sku_mismatch')

    if (!needsConfirm) throw err

    const message =
      data?.message ||
      'SKU looks like a different brand than the one selected. Confirm if this is intentional?'
    if (!window.confirm(message)) {
      const cancelled = new Error(message)
      cancelled.cancelled = true
      throw cancelled
    }

    return await saveFn({ ...payload, confirmBrandSkuAnomaly: true })
  }
}
