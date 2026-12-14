import { useState } from 'react'
import { CATEGORY_OPTIONS, WARRANTY_OPTIONS } from '../constants/productOptions'
import './BulkActions.css'

const BulkActions = ({ 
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

  const progressLabel = (() => {
    if (!bulkProgress || !(bulkProgress.total > 0)) return null
    const bits = [
      `${bulkProgress.label || 'Working'} ${bulkProgress.done}/${bulkProgress.total}`,
    ]
    if (bulkProgress.inFlight > 0) {
      bits.push(`${bulkProgress.inFlight} in flight`)
    }
    if (bulkProgress.timedOut > 0) {
      bits.push(`${bulkProgress.timedOut} timed out`)
    }
    if (bulkProgress.current) bits.push(bulkProgress.current)
    return bits.join(' · ')
  })()

  return (
    <div className="bulk-actions-toolbar">
      <div className="bulk-actions-info">
        <span className="selected-count">{selectedCount} selected</span>
        {progressLabel && (
          <span className="bulk-progress-label">{progressLabel}</span>
        )}
      </div>
      
      <div className="bulk-actions-buttons">
        {showEditForm ? (
          <form onSubmit={handleSubmit} className="bulk-edit-form">
            <input
              type="number"
              placeholder="Inventory"
              value={formData.inventory}
              onChange={(e) => setFormData({ ...formData, inventory: e.target.value })}
              className="bulk-input"
            />
            <input
              type="number"
              placeholder="Price"
              value={formData.price}
              onChange={(e) => setFormData({ ...formData, price: e.target.value })}
              className="bulk-input"
            />
            <input
              type="text"
              placeholder="Category"
              value={formData.category}
              onChange={(e) => setFormData({ ...formData, category: e.target.value })}
              className="bulk-input"
            />
            <select
              value={formData.warrantyPeriod}
              onChange={(e) => setFormData({ ...formData, warrantyPeriod: e.target.value })}
              className="bulk-select"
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
            <button type="submit" className="btn-apply">
              Apply
            </button>
            <button
              type="button"
              onClick={() => {
                setShowEditForm(false)
                setFormData({ inventory: '', price: '', category: '', warrantyPeriod: '' })
              }}
              className="btn-cancel"
            >
              Cancel
            </button>
          </form>
        ) : showCategoryForm ? (
          <form onSubmit={handleCategorySubmit} className="bulk-category-form">
            <select
              value={categoryValue}
              onChange={(e) => setCategoryValue(e.target.value)}
              className="bulk-select"
            >
              <option value="">Select Category</option>
              {CATEGORY_OPTIONS.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
            <button type="submit" className="btn-apply">
              Apply
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCategoryForm(false)
                setCategoryValue('')
              }}
              className="btn-cancel"
            >
              Cancel
            </button>
          </form>
        ) : (
          <>
            {typeof onBulkGetDetails === 'function' && (
              <button
                type="button"
                onClick={onBulkGetDetails}
                className="btn-bulk-get-details"
                disabled={bulkBusy}
                title="Get details for selected enrichable brands (does not publish)"
              >
                {bulkBusy && bulkProgress?.type === 'enrich'
                  ? 'Getting details…'
                  : 'Get details'}
              </button>
            )}
            {typeof onBulkApprove === 'function' && (
              <button
                type="button"
                onClick={onBulkApprove}
                className="btn-bulk-approve"
                disabled={bulkBusy}
                title="Approve & go live for selected unpublished products"
              >
                {bulkBusy && bulkProgress?.type === 'approve'
                  ? 'Publishing…'
                  : 'Approve & go live'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowEditForm(true)}
              className="btn-bulk-edit"
              disabled={bulkBusy}
            >
              Bulk Edit
            </button>
            <button
              type="button"
              onClick={() => setShowCategoryForm(true)}
              className="btn-change-category"
              disabled={bulkBusy}
            >
              Change Category
            </button>
            <button
              type="button"
              onClick={onBulkDelete}
              className="btn-delete-selected"
              disabled={bulkBusy}
            >
              Delete Selected
            </button>
            <button
              type="button"
              onClick={onBulkExportCSV}
              className="btn-export-csv"
              disabled={bulkBusy}
            >
              Export CSV
            </button>
            <button
              type="button"
              onClick={onClearSelection}
              className="btn-clear-selection"
              disabled={bulkBusy}
            >
              Clear
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export default BulkActions
