import { USN_MANDATORY } from '../utils/usn'

/**
 * Optional multi-USN input for Longines / Rado / Tissot product forms.
 */
export default function UsnListEditor({
  usns = [],
  onChange,
  disabled = false,
  classPrefix = '',
}) {
  const list = Array.isArray(usns) && usns.length > 0 ? usns : ['']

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

  return (
    <div className="usn-list-editor">
      <label style={{ display: 'block', marginBottom: '0.35rem' }}>
        USN {USN_MANDATORY ? '' : '(optional)'}
      </label>
      <p style={{ margin: '0 0 0.5rem', fontSize: '12px', color: '#64748b' }}>
        One unique serial number per physical piece. Inventory should match the
        number of available USNs once stock is fully tagged.
      </p>
      {list.map((usn, index) => (
        <div
          key={index}
          style={{
            display: 'flex',
            gap: '0.5rem',
            marginBottom: '0.4rem',
            alignItems: 'center',
          }}
        >
          <input
            type="text"
            value={usn}
            onChange={(e) => updateAt(index, e.target.value)}
            disabled={disabled}
            placeholder={`USN ${index + 1}`}
            className={inputClass}
            style={{ flex: 1 }}
            autoComplete="off"
          />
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
      ))}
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
