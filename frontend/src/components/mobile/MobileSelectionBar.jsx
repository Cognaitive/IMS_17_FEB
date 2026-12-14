import { useState } from 'react'
import { CATEGORY_OPTIONS, WARRANTY_OPTIONS } from '../../constants/productOptions'
import './MobileSelectionBar.css'

const MobileSelectionBar = ({ 
  selectedCount, 
  selectedIds,
  products,
  onBulkEdit, 
  onBulkDelete,
  onBulkCategoryChange,
  onBulkExportCSV,
  onBulkGetDetails,
  onBulkApprove,
  bulkBusy = false,
  bulkProgress = null,
  onClearSelection 
}) => {
  const [showEditForm, setShowEditForm] = useState(false)
  const [showCategoryForm, setShowCategoryForm] = useState(false)
  const [formData, setFormData] = useState({
    inventory: '',
    price: '',
    category: '',
    warrantyPeriod: '',
  })
  const [categoryValue, setCategoryValue] = useState('')

  const handleSubmit = (e) => {
    e.preventDefault()
    const updates = {}
    
    if (formData.inventory !== '') {
      updates.inventory = parseFloat(formData.inventory) || 0
    }
    if (formData.price !== '') {
      updates.price = parseFloat(formData.price) || 0
    }
    if (formData.category !== '') {
      updates.category = formData.category
    }
    if (formData.warrantyPeriod !== '') {
      updates.warrantyPeriod = formData.warrantyPeriod
    }

    if (Object.keys(updates).length === 0) {
      alert('Please enter at least one field to update')
      return
    }

    onBulkEdit(updates)
    setShowEditForm(false)
    setFormData({ inventory: '', price: '', category: '', warrantyPeriod: '' })
  }

  const handleCategorySubmit = (e) => {
    e.preventDefault()
    if (!categoryValue) {
      alert('Please select a category')
      return
    }
    onBulkCategoryChange(categoryValue)
    setShowCategoryForm(false)
    setCategoryValue('')
  }

  if (showEditForm) {
    return (
      <div className="mobile-selection-bar edit-mode">
        <form onSubmit={handleSubmit} className="mobile-bulk-form">
          <input
            type="number"
            placeholder="Inventory"
            value={formData.inventory}
            onChange={(e) => setFormData({ ...formData, inventory: e.target.value })}
            className="mobile-bulk-input"
          />
          <input
            type="number"
            placeholder="Price"
            value={formData.price}
            onChange={(e) => setFormData({ ...formData, price: e.target.value })}
            className="mobile-bulk-input"
          />
          <input
            type="text"
            placeholder="Category"
            value={formData.category}
            onChange={(e) => setFormData({ ...formData, category: e.target.value })}
            className="mobile-bulk-input"
          />
          <select
            value={formData.warrantyPeriod}
            onChange={(e) => setFormData({ ...formData, warrantyPeriod: e.target.value })}
            className="mobile-bulk-select"
          >
            <option value="">Select Warranty</option>
            {WARRANTY_OPTIONS.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
            {formData.warrantyPeriod && !WARRANTY_OPTIONS.includes(formData.warrantyPeriod) && (
              <option value={formData.warrantyPeriod}>
                {formData.warrantyPeriod}
              </option>
            )}
          </select>
          <div className="mobile-bulk-actions">
            <button type="submit" className="btn-apply-mobile">
              Apply
            </button>
            <button
              type="button"
              onClick={() => {
                setShowEditForm(false)
                setFormData({ inventory: '', price: '', category: '', warrantyPeriod: '' })
              }}
              className="btn-cancel-mobile"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    )
  }

  if (showCategoryForm) {
    return (
      <div className="mobile-selection-bar edit-mode">
        <form onSubmit={handleCategorySubmit} className="mobile-bulk-form">
          <select
            value={categoryValue}
            onChange={(e) => setCategoryValue(e.target.value)}
            className="mobile-bulk-select"
          >
            <option value="">Select Category</option>
            {CATEGORY_OPTIONS.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
          <div className="mobile-bulk-actions">
            <button type="submit" className="btn-apply-mobile">
              Apply
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCategoryForm(false)
                setCategoryValue('')
              }}
              className="btn-cancel-mobile"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    )
  }

  const progressLabel = (() => {
    if (!bulkProgress || !(bulkProgress.total > 0)) return null
    const bits = [`${bulkProgress.done}/${bulkProgress.total}`]
    if (bulkProgress.inFlight > 0) {
      bits.push(`${bulkProgress.inFlight} in flight`)
    }
    if (bulkProgress.timedOut > 0) {
      bits.push(`${bulkProgress.timedOut} timed out`)
    }
    return bits.join(' · ')
  })()

  return (
    <div className="mobile-selection-bar">
      <div className="mobile-selection-info">
        <span className="mobile-selected-count">{selectedCount} selected</span>
        {progressLabel && (
          <span className="mobile-bulk-progress">{progressLabel}</span>
        )}
      </div>
      <div className="mobile-selection-actions">
        {typeof onBulkGetDetails === 'function' && (
          <button
            type="button"
            onClick={onBulkGetDetails}
            className="btn-get-details-mobile"
            disabled={bulkBusy}
          >
            {bulkBusy && bulkProgress?.type === 'enrich' ? '…' : 'Details'}
          </button>
        )}
        {typeof onBulkApprove === 'function' && (
          <button
            type="button"
            onClick={onBulkApprove}
            className="btn-approve-mobile"
            disabled={bulkBusy}
          >
            {bulkBusy && bulkProgress?.type === 'approve' ? '…' : 'Approve'}
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowEditForm(true)}
          className="btn-bulk-edit-mobile"
          disabled={bulkBusy}
        >
          Edit
        </button>
        <button
          type="button"
          onClick={() => setShowCategoryForm(true)}
          className="btn-change-category-mobile"
          disabled={bulkBusy}
        >
          Category
        </button>
        <button
          type="button"
          onClick={onBulkDelete}
          className="btn-delete-mobile"
          disabled={bulkBusy}
        >
          Delete
        </button>
        <button
          type="button"
          onClick={onBulkExportCSV}
          className="btn-export-mobile"
          disabled={bulkBusy}
        >
          Export
        </button>
        <button
          type="button"
          onClick={onClearSelection}
          className="btn-clear-mobile"
          disabled={bulkBusy}
        >
          Clear
        </button>
      </div>
    </div>
  )
}

export default MobileSelectionBar
