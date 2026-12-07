/**
 * Retry product create/patch when API soft-flags high inventory (51–100).
 * Hard blocks (e.g. 20495) still throw with a clear message.
 */

export async function saveWithInventoryGuard(saveFn, payload) {
  try {
    return await saveFn(payload)
  } catch (err) {
    const data = err.response?.data
    const code = data?.code
    // Match inventory codes only — brand↔SKU soft confirms use a separate guard.
    const needsConfirm =
      code === 'INVENTORY_ANOMALY_CONFIRM' ||
      (data?.data?.requiresConfirmation &&
        (code == null || String(code).startsWith('INVENTORY_')))

    if (!needsConfirm) throw err

    const message =
      data?.message ||
      'Inventory looks unusually high for a single watch SKU. Confirm if this is intentional?'
    if (!window.confirm(message)) {
      const cancelled = new Error(message)
      cancelled.cancelled = true
      throw cancelled
    }

    return await saveFn({ ...payload, confirmInventoryAnomaly: true })
  }
}
