import { USN_MANDATORY } from '../utils/usn'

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

/**
 * Optional multi-USN input for Longines / Rado / Tissot product forms.
 * Shown on Create / Edit / View (read-only when disabled).
 * acquisitionByUsn: { [usnLower]: { acquiredAt, source } }
 */
export default function UsnListEditor({
  usns = [],
  onChange,
  disabled = false,
  classPrefix = '',
  acquisitionByUsn = null,
}) {
  const normalized = Array.isArray(usns)
    ? usns.map((u) => String(u || '').trim()).filter(Boolean)
    : []
  const list = !disabled
    ? (normalized.length > 0 ? normalized : [''])
    : normalized

  const dateFor = (usn) => {
    if (!acquisitionByUsn || !usn) return ''
    const hit =
      acquisitionByUsn[usn] ||
      acquisitionByUsn[String(usn).toLowerCase()]
    return formatAcquired(hit?.acquiredAt)
  }

  const updateAt = (index, value) => {
    const next = [...list]
    next[index] = value
    onChange(next)
  }

  const addRow = () => {
    onChange([...list, ''])
  }

  const removeAt = (index) => {
    if (list.length <= 1) {
      onChange([''])
      return
    }
    onChange(list.filter((_, i) => i !== index))
  }

  const inputClass = classPrefix ? `${classPrefix}-input` : undefined
  const btnClass = classPrefix ? `${classPrefix}-btn` : undefined
  const valueClass = classPrefix ? `${classPrefix}-input-readonly` : 'form-input-readonly'

  return (
    <div className="usn-list-editor">
      <label style={{ display: 'block', marginBottom: '0.35rem' }}>
        {disabled ? 'Available USNs' : `USN ${USN_MANDATORY ? '' : '(optional)'}`.trim()}
      </label>
      {!disabled && (
        <p style={{ margin: '0 0 0.5rem', fontSize: '12px', color: '#64748b' }}>
          One unique serial number per physical piece. Inventory should match the
          number of available USNs once stock is fully tagged.
        </p>
      )}
      {disabled && list.length === 0 ? (
        <div
          className={valueClass}
          style={{
            padding: '0.75rem',
            background: '#f8f9fa',
            border: '1px solid #ddd',
            borderRadius: '4px',
            color: '#64748b',
          }}
        >
          No USNs recorded
        </div>
      ) : (
        list.map((usn, index) => (
          <div
            key={index}
            style={{
              display: 'flex',
              gap: '0.5rem',
              marginBottom: '0.4rem',
              alignItems: 'center',
            }}
          >
            {disabled ? (
              <div
                className={valueClass}
                style={{
                  flex: 1,
                  padding: '0.75rem',
                  background: '#f8f9fa',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  color: '#333',
                }}
              >
                {usn}
                {dateFor(usn) ? (
                  <span style={{ marginLeft: 8, fontSize: 12, color: '#64748b' }}>
                    · acquired {dateFor(usn)}
                  </span>
                ) : null}
              </div>
            ) : (
              <input
                type="text"
                value={usn}
                onChange={(e) => updateAt(index, e.target.value)}
                placeholder={`USN ${index + 1}`}
                className={inputClass}
                style={{ flex: 1 }}
                autoComplete="off"
              />
            )}
            {!disabled && (
              <button
                type="button"
                onClick={() => removeAt(index)}
                className={btnClass}
                aria-label="Remove USN"
                style={{
                  border: '1px solid #ddd',
                  background: '#f8f9fa',
                  borderRadius: 4,
                  padding: '0.35rem 0.6rem',
                  cursor: 'pointer',
                }}
              >
                −
              </button>
            )}
          </div>
        ))
      )}
      {!disabled && (
        <button
          type="button"
          onClick={addRow}
          className={btnClass}
          style={{
            marginTop: '0.25rem',
            border: '1px dashed #94a3b8',
            background: 'transparent',
            borderRadius: 4,
            padding: '0.35rem 0.75rem',
            cursor: 'pointer',
            fontSize: '13px',
            color: '#334155',
          }}
        >
          + Add USN
        </button>
      )}
    </div>
  )
}
