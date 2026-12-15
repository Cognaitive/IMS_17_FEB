import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { getDisplayBrand } from '../utils/brandUtils'
import { isUsnBrand, normalizeUsnList } from '../utils/usn'
import {
  getProducts,
  getProduct,
  getProductUsnAcquisitions,
  markProductUsnsSold,
  markUsnsSoldBySku,
} from '../services/productService'
import './MarkUsnSoldModal.css'

function formatAcquired(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

function todayIsoDate() {
  const d = new Date()
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/** Local calendar day → ISO at noon local (avoids UTC day-shift). */
function soldAtFromDateInput(dateStr) {
  if (!dateStr) return new Date().toISOString()
  const [y, m, d] = String(dateStr).split('-').map(Number)
  if (!y || !m || !d) return new Date().toISOString()
  return new Date(y, m - 1, d, 12, 0, 0).toISOString()
}

function parseBulkPreview(raw) {
  const lines = String(raw || '').split(/\r?\n/)
  const items = []
  const errors = []
  lines.forEach((line, idx) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) return
    let sku = ''
    let usn = ''
    const colon = trimmed.match(/^(.+?)\s*[:=]\s*(.+)$/)
    if (colon) {
      sku = colon[1].trim()
      usn = colon[2].trim()
    } else if (trimmed.includes(',') || trimmed.includes('\t')) {
      const parts = trimmed.split(/[,\t]/).map((p) => p.trim()).filter(Boolean)
      if (parts.length >= 2) {
        sku = parts[0]
        usn = parts.slice(1).join(' ')
      }
    } else {
      const parts = trimmed.split(/\s+/)
      if (parts.length >= 2) {
        usn = parts[parts.length - 1]
        sku = parts.slice(0, -1).join(' ')
      }
    }
    if (!sku || !usn) {
      errors.push({ line: idx + 1, raw: trimmed })
      return
    }
    items.push({ sku, usn, line: idx + 1 })
  })
  return { items, errors }
}

/**
 * Staff control: mark Longines / Rado / Tissot USNs sold (UsnSale + remove availableUsns).
 * Open from dashboard or with a product prefilled from ProductModal.
 */
export default function MarkUsnSoldModal({
  isOpen,
  onClose,
  product: initialProduct = null,
  onSold,
}) {
  const [tab, setTab] = useState(initialProduct ? 'single' : 'single')
  const [skuQuery, setSkuQuery] = useState(initialProduct?.sku || '')
  const [product, setProduct] = useState(initialProduct)
  const [lookupBusy, setLookupBusy] = useState(false)
  const [selectedUsns, setSelectedUsns] = useState([])
  const [typedUsn, setTypedUsn] = useState('')
  const [soldDate, setSoldDate] = useState(todayIsoDate())
  const [bulkText, setBulkText] = useState('')
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [resultMsg, setResultMsg] = useState('')
  const [resultTone, setResultTone] = useState('ok')
  const [queuedRows, setQueuedRows] = useState([])
  const [acquisitionByUsn, setAcquisitionByUsn] = useState(null)

  useEffect(() => {
    if (!isOpen) return
    setTab('single')
    setSkuQuery(initialProduct?.sku || '')
    setProduct(initialProduct || null)
    setSelectedUsns([])
    setTypedUsn('')
    setSoldDate(todayIsoDate())
    setBulkText('')
    setNote('')
    setResultMsg('')
    setResultTone('ok')
    setQueuedRows([])
    setAcquisitionByUsn(null)
    let cancelled = false
    if (initialProduct?._id) {
      getProduct(initialProduct._id)
        .then((full) => {
          if (cancelled) return
          const p = full?.data || full
          if (p?._id) {
            setProduct(p)
            setSkuQuery(p.sku || initialProduct.sku || '')
          }
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [isOpen, initialProduct?._id, initialProduct?.sku])

  useEffect(() => {
    if (!isOpen || !product?._id || !isUsnBrand(product.brand)) {
      setAcquisitionByUsn(null)
      return
    }
    let cancelled = false
    getProductUsnAcquisitions(product._id, { availableOnly: true })
      .then((res) => {
        if (cancelled) return
        const rows = res?.data || res || []
        const map = {}
        for (const row of Array.isArray(rows) ? rows : []) {
          if (!row?.usn) continue
          map[String(row.usn).toLowerCase()] = row
        }
        setAcquisitionByUsn(map)
      })
      .catch(() => {
        if (!cancelled) setAcquisitionByUsn(null)
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, product?._id, product?.brand])

  const available = useMemo(
    () => normalizeUsnList(product?.availableUsns || []),
    [product]
  )

  const bulkPreview = useMemo(() => parseBulkPreview(bulkText), [bulkText])

  if (!isOpen) return null

  const lookupSku = async () => {
    const q = skuQuery.trim()
    if (!q) {
      toast.error('Enter a SKU or model')
      return
    }
    setLookupBusy(true)
    setResultMsg('')
    try {
      const res = await getProducts({ search: q, limit: 20, page: 1 })
      const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : []
      const exact = list.find(
        (p) => String(p.sku || '').toLowerCase() === q.toLowerCase()
      )
      const usnHits = list.filter((p) => isUsnBrand(p.brand))
      const pick = exact || usnHits[0] || list[0]
      if (!pick) {
        toast.error(`No product for “${q}”`)
        setProduct(null)
        return
      }
      if (!isUsnBrand(pick.brand)) {
        toast.error('Only Longines / Rado / Tissot have USNs')
        setProduct(null)
        return
      }
      // Refresh full product for availableUsns
      const full = await getProduct(pick._id)
      const p = full?.data || full
      setProduct(p)
      setSkuQuery(p.sku || q)
      setSelectedUsns([])
      setTypedUsn('')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Lookup failed')
    } finally {
      setLookupBusy(false)
    }
  }

  const toggleUsn = (usn) => {
    setSelectedUsns((prev) => {
      const has = prev.some((u) => u.toLowerCase() === usn.toLowerCase())
      if (has) return prev.filter((u) => u.toLowerCase() !== usn.toLowerCase())
      return [...prev, usn]
    })
  }

  const usnsToSell = () => {
    const fromType = typedUsn.trim() ? [typedUsn.trim()] : []
    return normalizeUsnList([...selectedUsns, ...fromType])
  }

  const submitSingle = async () => {
    if (!product?._id) {
      toast.error('Look up a SKU first')
      return
    }
    const usns = usnsToSell()
    if (!usns.length) {
      toast.error('Pick or type a serial number')
      return
    }
    setSubmitting(true)
    setResultMsg('')
    setQueuedRows([])
    try {
      const res = await markProductUsnsSold(product._id, {
        usns,
        soldAt: soldAtFromDateInput(soldDate),
        note: note.trim() || undefined,
      })
      const data = res?.data || res
      const queued = Array.isArray(data.queued) ? data.queued : []
      const soldCount = (data.soldNew || []).length
      const next = {
        ...product,
        availableUsns: data.availableUsns ?? product.availableUsns,
        ...(data.inventory != null ? { inventory: data.inventory } : {}),
      }
      setProduct(next)
      setSelectedUsns([])
      setTypedUsn('')
      const alreadyCount = (data.alreadySold || []).length
      const msg =
        res?.message ||
        (queued.length && !soldCount
          ? 'Not sold; queued for approval'
          : `Marked ${soldCount} sold`)
      setResultMsg(msg)
      setResultTone(queued.length ? 'warn' : 'ok')
      setQueuedRows(queued)
      if (soldCount > 0 || (alreadyCount > 0 && !queued.length)) toast.success(msg)
      else toast(msg)
      onSold?.(next, data)
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not mark sold')
    } finally {
      setSubmitting(false)
    }
  }

  const submitBulk = async () => {
    if (!bulkPreview.items.length) {
      toast.error('Paste lines like SKU: serial')
      return
    }
    setSubmitting(true)
    setResultMsg('')
    setQueuedRows([])
    try {
      const res = await markUsnsSoldBySku({
        bulkText,
        soldAt: soldAtFromDateInput(soldDate),
        note: note.trim() || undefined,
      })
      const data = res?.data || res
      const queued = Array.isArray(data.queued) ? data.queued : []
      const fail = data.failures?.length || 0
      const soldCount = (data.results || []).reduce(
        (n, r) => n + (r.soldNew?.length || 0),
        0
      )
      const msg = [
        res?.message ||
          (queued.length && !soldCount
            ? 'Not sold; queued for approval'
            : `Marked ${soldCount} sold`),
        fail ? `${fail} not queued` : '',
      ]
        .filter(Boolean)
        .join(' · ')
      setResultMsg(msg)
      setResultTone(queued.length ? 'warn' : 'ok')
      setQueuedRows(queued)
      if (soldCount > 0) toast.success(msg)
      else if (queued.length) toast(msg)
      else toast.error(data.failures?.[0]?.message || msg || 'Nothing marked sold')
      if (fail && data.failures?.length) {
        console.warn('USN mark-sold failures', data.failures)
      }
      onSold?.(null, data)
      if (soldCount > 0 && !queued.length && !fail) setBulkText('')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Bulk mark sold failed')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mark-usn-overlay" onClick={onClose}>
      <div
        className="mark-usn-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mark-usn-title"
      >
        <div className="mark-usn-header">
          <h3 id="mark-usn-title">Mark USN sold</h3>
          <p className="mark-usn-sub">
            Longines / Rado / Tissot — records the sale, removes the serial
            from available stock, and reduces inventory by 1. A serial that
            cannot be sold is queued for approval.
          </p>
          <button
            type="button"
            className="mark-usn-close"
            onClick={onClose}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="mark-usn-tabs">
          <button
            type="button"
            className={tab === 'single' ? 'active' : ''}
            onClick={() => setTab('single')}
          >
            SKU → serial
          </button>
          <button
            type="button"
            className={tab === 'bulk' ? 'active' : ''}
            onClick={() => setTab('bulk')}
          >
            Bulk paste
          </button>
        </div>

        <div className="mark-usn-date-row">
          <label htmlFor="mark-usn-date">Sale date</label>
          <input
            id="mark-usn-date"
            type="date"
            value={soldDate}
            onChange={(e) => setSoldDate(e.target.value)}
            disabled={submitting}
          />
          <button
            type="button"
            className="mark-usn-linkish"
            onClick={() => setSoldDate(todayIsoDate())}
            disabled={submitting}
          >
            Today
          </button>
        </div>

        <label className="mark-usn-label" htmlFor="mark-usn-note">
          Note (optional)
        </label>
        <textarea
          id="mark-usn-note"
          className="mark-usn-note"
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Saved on the mismatch queue if this serial cannot be sold"
          disabled={submitting}
        />

        {tab === 'single' ? (
          <div className="mark-usn-body">
            <label className="mark-usn-label" htmlFor="mark-usn-sku">
              Model / SKU
            </label>
            <div className="mark-usn-sku-row">
              <input
                id="mark-usn-sku"
                type="text"
                value={skuQuery}
                onChange={(e) => setSkuQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    lookupSku()
                  }
                }}
                placeholder="e.g. L3.781.4.96.6"
                disabled={submitting || !!initialProduct}
                autoFocus={!initialProduct}
              />
              {!initialProduct && (
                <button
                  type="button"
                  className="mark-usn-btn secondary"
                  onClick={lookupSku}
                  disabled={lookupBusy || submitting}
                >
                  {lookupBusy ? '…' : 'Find'}
                </button>
              )}
            </div>

            {product && (
              <div className="mark-usn-product">
                <div className="mark-usn-product-meta">
                  <strong>{product.sku}</strong>
                  <span>
                    {getDisplayBrand(product.brand)}
                    {product.title ? ` · ${product.title}` : ''}
                  </span>
                </div>

                <label className="mark-usn-label">Available serials</label>
                {available.length === 0 ? (
                  <p className="mark-usn-muted">No available USNs on this listing.</p>
                ) : (
                  <div className="mark-usn-chips">
                    {available.map((usn) => {
                      const checked = selectedUsns.some(
                        (u) => u.toLowerCase() === usn.toLowerCase()
                      )
                      return (
                        <label
                          key={usn}
                          className={`mark-usn-chip ${checked ? 'on' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleUsn(usn)}
                            disabled={submitting}
                          />
                          {usn}
                          {formatAcquired(
                            acquisitionByUsn?.[usn.toLowerCase()]?.acquiredAt
                          ) ? (
                            <span className="mark-usn-chip-date">
                              {' '}
                              ·{' '}
                              {formatAcquired(
                                acquisitionByUsn[usn.toLowerCase()].acquiredAt
                              )}
                            </span>
                          ) : null}
                        </label>
                      )
                    })}
                  </div>
                )}

                <label className="mark-usn-label" htmlFor="mark-usn-typed">
                  Or type serial
                </label>
                <input
                  id="mark-usn-typed"
                  type="text"
                  value={typedUsn}
                  onChange={(e) => setTypedUsn(e.target.value)}
                  placeholder="Available serial, or one to queue if it is not"
                  disabled={submitting}
                  autoComplete="off"
                />

                <button
                  type="button"
                  className="mark-usn-btn primary"
                  onClick={submitSingle}
                  disabled={submitting}
                >
                  {submitting ? 'Saving…' : 'Mark sold'}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="mark-usn-body">
            <label className="mark-usn-label" htmlFor="mark-usn-bulk">
              Paste lines
            </label>
            <textarea
              id="mark-usn-bulk"
              className="mark-usn-bulk"
              rows={8}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={'L3.781.4.96.6: 12345678\nRado SKU: AB123456\nT137.410: 998877'}
              disabled={submitting}
            />
            <p className="mark-usn-muted">
              Formats: <code>SKU: USN</code>, <code>SKU,USN</code>, or{' '}
              <code>SKU USN</code>. {bulkPreview.items.length} line(s) ready
              {bulkPreview.errors.length
                ? ` · ${bulkPreview.errors.length} invalid`
                : ''}
              .
            </p>
            <button
              type="button"
              className="mark-usn-btn primary"
              onClick={submitBulk}
              disabled={submitting || !bulkPreview.items.length}
            >
              {submitting ? 'Saving…' : 'Mark all sold'}
            </button>
          </div>
        )}

        {resultMsg ? (
          <div className={`mark-usn-result${resultTone === 'warn' ? ' warn' : ''}`}>
            <p>{resultMsg}</p>
            {queuedRows.length ? (
              <ul className="mark-usn-queued">
                {queuedRows.map((row) => (
                  <li key={row.reportId || `${row.sku}:${row.usn}`}>
                    {row.sku ? `${row.sku} · ` : ''}
                    {row.usn}: not sold; queued for approval
                    {row.reason ? ` (${row.reason})` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
