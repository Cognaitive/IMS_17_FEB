import { useState, useEffect, useRef, useContext } from 'react'
import { AuthContext } from '../../context/AuthContext'
import { useCreateProduct, usePatchProduct, useProduct } from '../../hooks/useProducts'
// Unified image pipeline: use product.images directly
import { getDisplayBrand } from '../../utils/brandUtils'
import { isStaff } from '../../utils/roles'
import { isUsnBrand, normalizeUsnList } from '../../utils/usn'
import ImageGallery from '../ImageGallery'
import ImageManager from '../ImageManager'
import UsnListEditor from '../UsnListEditor'
import {
  CATEGORY_OPTIONS,
  CASE_MATERIAL_OPTIONS,
  DIAL_COLOR_OPTIONS,
  WATER_RESISTANCE_OPTIONS,
  WARRANTY_OPTIONS,
  MOVEMENT_OPTIONS,
  GENDER_OPTIONS,
  STRAP_COLOR_OPTIONS,
  CASE_SHAPE_OPTIONS,
  STRAP_MATERIAL_OPTIONS,
  getSavedCustomOptions,
  saveCustomOption,
} from '../../constants/productOptions'
import { useMemo } from 'react'
import { saveWithInventoryGuard } from '../../utils/saveWithInventoryGuard'
import { saveWithBrandSkuGuard } from '../../utils/saveWithBrandSkuGuard'
import { getProductUsnAcquisitions } from '../../services/productService'
import './MobileProductModal.css'

const MobileProductModal = ({
  product,
  mode,
  onClose,
  onSave,
  brands = [],
  isOwner,
  dynamicDialColors = [],
  dynamicStrapColors = [],
  dynamicCategories = [],
  dynamicCaseMaterials = [],
  dynamicWaterResistances = [],
  dynamicWarrantyPeriods = [],
  dynamicMovements = [],
  dynamicGenders = [],
  dynamicCaseShapes = [],
  dynamicStrapMaterials = [],
  canEditSeo,
  onMarkUsnSold,
  boutiqueActivity = null,
}) => {
  const { user } = useContext(AuthContext)
  const isBasicInfoReadOnly = mode === 'view' || (isStaff(user) && user?.canEditBasicInfo === false)
  const [formData, setFormData] = useState({
    brand: '',
    sku: '',
    title: '',
    category: '',
    inventory: 0,
    availableUsns: [],
    price: 0,
    oldPrice: 0,
    description: '',
    caseMaterial: '',
    dialColor: '',
    waterResistance: '',
    warrantyPeriod: '',
    movement: '',
    gender: '',
    caseSize: '',
    strapColor: '',
    caseShape: '',
    images: [],
    strapMaterial: '',
    seoTitle: '',
    seoDescription: '',
    seoKeywords: '',
    seoImage: '',
  })
  const [error, setError] = useState('')
  const [acquisitionByUsn, setAcquisitionByUsn] = useState(null)
  const [activeSection, setActiveSection] = useState('basic')
  const [samePriceChecked, setSamePriceChecked] = useState(false)
  const [isDirty, setIsDirty] = useState(false)
  const [showCustomDial, setShowCustomDial] = useState(false)
  const [showCustomStrap, setShowCustomStrap] = useState(false)
  const [showCustomBrand, setShowCustomBrand] = useState(false)
  const [showCustomCategory, setShowCustomCategory] = useState(false)
  const [showCustomGender, setShowCustomGender] = useState(false)
  const [showCustomMovement, setShowCustomMovement] = useState(false)
  const [showCustomCaseMaterial, setShowCustomCaseMaterial] = useState(false)
  const [showCustomCaseShape, setShowCustomCaseShape] = useState(false)
  const [showCustomStrapMaterial, setShowCustomStrapMaterial] = useState(false)
  const [showCustomWaterResistance, setShowCustomWaterResistance] = useState(false)
  const [showCustomWarranty, setShowCustomWarranty] = useState(false)

  const brandOptions = useMemo(() => {
    const saved = getSavedCustomOptions('brand')
    const list = Array.from(new Set([...brands.filter(Boolean).map(b => b.trim()).filter(Boolean), ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [brands])

  const categoryOptions = useMemo(() => {
    const saved = getSavedCustomOptions('category')
    const list = Array.from(new Set([...CATEGORY_OPTIONS, ...dynamicCategories, ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicCategories])

  const dialColors = useMemo(() => {
    const saved = getSavedCustomOptions('dialColor')
    const list = Array.from(new Set([...DIAL_COLOR_OPTIONS, ...dynamicDialColors, ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicDialColors])

  const strapColors = useMemo(() => {
    const saved = getSavedCustomOptions('strapColor')
    const list = Array.from(new Set([...STRAP_COLOR_OPTIONS, ...dynamicStrapColors, ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicStrapColors])

  const genderOptions = useMemo(() => {
    const saved = getSavedCustomOptions('gender')
    const list = Array.from(new Set([...GENDER_OPTIONS, ...dynamicGenders, ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicGenders])

  const movementOptions = useMemo(() => {
    const saved = getSavedCustomOptions('movement')
    const list = Array.from(new Set([...MOVEMENT_OPTIONS, ...dynamicMovements, ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicMovements])

  const caseMaterialOptions = useMemo(() => {
    const saved = getSavedCustomOptions('caseMaterial')
    const list = Array.from(new Set([...CASE_MATERIAL_OPTIONS, ...dynamicCaseMaterials, ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicCaseMaterials])

  const caseShapeOptions = useMemo(() => {
    const saved = getSavedCustomOptions('caseShape')
    const list = Array.from(new Set([...CASE_SHAPE_OPTIONS, ...dynamicCaseShapes, ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicCaseShapes])

  const strapMaterialOptions = useMemo(() => {
    const saved = getSavedCustomOptions('strapMaterial')
    const list = Array.from(new Set([...STRAP_MATERIAL_OPTIONS, ...dynamicStrapMaterials, ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicStrapMaterials])

  const waterResistanceOptions = useMemo(() => {
    const saved = getSavedCustomOptions('waterResistance')
    const list = Array.from(new Set([...WATER_RESISTANCE_OPTIONS, ...dynamicWaterResistances, ...saved]))
      .filter(item => item && item.trim().toLowerCase() !== '30m' && item.trim().toLowerCase() !== '30 m')
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicWaterResistances])

  const warrantyOptions = useMemo(() => {
    const saved = getSavedCustomOptions('warrantyPeriod')
    const list = Array.from(new Set([...WARRANTY_OPTIONS, ...dynamicWarrantyPeriods, ...saved]))
    if (!list.includes('Custom...')) list.push('Custom...')
    return list
  }, [dynamicWarrantyPeriods])
  const imagesOrderRef = useRef(null)

  const createMutation = useCreateProduct()
  const patchMutation = usePatchProduct()

  // Fetch full product when modal opens (only if product._id exists)
  const { data: fullProductData } = useProduct(product?._id)
  const fullProduct = fullProductData?.data
  const displayProduct = fullProduct || product

  useEffect(() => {
    const id = displayProduct?._id
    const brand = displayProduct?.brand || formData.brand
    if (!id || !isUsnBrand(brand)) {
      setAcquisitionByUsn(null)
      return
    }
    let cancelled = false
    getProductUsnAcquisitions(id, { availableOnly: true })
      .then((res) => {
        if (cancelled) return
        const rows = res?.data || res || []
        const map = {}
        for (const row of Array.isArray(rows) ? rows : []) {
          if (!row?.usn) continue
          map[String(row.usn).toLowerCase()] = row
          map[row.usn] = row
        }
        setAcquisitionByUsn(map)
      })
      .catch(() => {
        if (!cancelled) setAcquisitionByUsn(null)
      })
    return () => {
      cancelled = true
    }
  }, [displayProduct?._id, displayProduct?.brand, formData.brand])

  useEffect(() => {
    const productId = displayProduct?._id != null ? String(displayProduct._id) : null
    if (!productId) return
    if (isDirty) return

    const initialImages = Array.isArray(displayProduct.images) ? [...displayProduct.images] : []
    imagesOrderRef.current = initialImages
    setFormData((prev) => ({
      ...prev,
      brand: displayProduct.brand || prev.brand || '',
      sku: displayProduct.sku || prev.sku || '',
      title: displayProduct.title || '',
      category: displayProduct.category || '',
      inventory: displayProduct.inventory ?? 0,
      availableUsns: Array.isArray(displayProduct.availableUsns)
        ? [...displayProduct.availableUsns]
        : [],
      price: displayProduct.price ?? 0,
      oldPrice: displayProduct.oldPrice ?? displayProduct.price ?? 0,
      description: displayProduct.description || '',
      images: initialImages,

      // Product Details (flat fields)
      caseMaterial: displayProduct.caseMaterial || '',
      dialColor: displayProduct.dialColor || '',
      waterResistance: displayProduct.waterResistance || '',
      warrantyPeriod: displayProduct.warrantyPeriod || '',
      movement: displayProduct.movement || '',
      gender: displayProduct.gender || '',
      strapColor: displayProduct.strapColor || '',
      caseShape: displayProduct.caseShape || '',
      caseSize: displayProduct.caseSize || '',
      strapMaterial: displayProduct.strapMaterial || '',
      seoTitle: displayProduct.seoTitle || '',
      seoDescription: displayProduct.seoDescription || '',
      seoKeywords: displayProduct.seoKeywords || '',
      seoImage: displayProduct.seoImage || '',
    }))

    const price = displayProduct.price ?? 0
    const oldPrice = displayProduct.oldPrice ?? price
    setSamePriceChecked(oldPrice === price)
    setShowCustomDial(false)
    setShowCustomStrap(false)
    setShowCustomBrand(false)
    setShowCustomCategory(false)
  }, [displayProduct, isDirty])

  // When modal opens for a different product, allow form sync again
  useEffect(() => {
    setIsDirty(false)
    imagesOrderRef.current = null
  }, [product?._id])

  useEffect(() => {
    if (samePriceChecked) {
      setFormData((prev) => ({
        ...prev,
        oldPrice: prev.price,
      }))
    }
  }, [samePriceChecked])

  const handleChange = (e) => {
    const { name, value } = e.target
    const newValue = name === 'inventory' || name === 'price' || name === 'oldPrice' ? parseFloat(value) || 0 : value

    setIsDirty(true)
    
    if (name === 'brand') {
      if (value === 'Custom...') {
        setShowCustomBrand(true)
        setFormData((prev) => ({ ...prev, brand: '' }))
      } else {
        setShowCustomBrand(false)
        setFormData((prev) => ({ ...prev, brand: value }))
      }
    } else if (name === 'category') {
      if (value === 'Custom...') {
        setShowCustomCategory(true)
        setFormData((prev) => ({ ...prev, category: '' }))
      } else {
        setShowCustomCategory(false)
        setFormData((prev) => ({ ...prev, category: value }))
      }
    } else if (name === 'dialColor') {
      if (value === 'Custom...') {
        setShowCustomDial(true)
        setFormData((prev) => ({ ...prev, dialColor: '' }))
      } else {
        setShowCustomDial(false)
        setFormData((prev) => ({ ...prev, dialColor: value }))
      }
    } else if (name === 'strapColor') {
      if (value === 'Custom...') {
        setShowCustomStrap(true)
        setFormData((prev) => ({ ...prev, strapColor: '' }))
      } else {
        setShowCustomStrap(false)
        setFormData((prev) => ({ ...prev, strapColor: value }))
      }
    } else if (name === 'gender') {
      if (value === 'Custom...') {
        setShowCustomGender(true)
        setFormData((prev) => ({ ...prev, gender: '' }))
      } else {
        setShowCustomGender(false)
        setFormData((prev) => ({ ...prev, gender: value }))
      }
    } else if (name === 'movement') {
      if (value === 'Custom...') {
        setShowCustomMovement(true)
        setFormData((prev) => ({ ...prev, movement: '' }))
      } else {
        setShowCustomMovement(false)
        setFormData((prev) => ({ ...prev, movement: value }))
      }
    } else if (name === 'caseMaterial') {
      if (value === 'Custom...') {
        setShowCustomCaseMaterial(true)
        setFormData((prev) => ({ ...prev, caseMaterial: '' }))
      } else {
        setShowCustomCaseMaterial(false)
        setFormData((prev) => ({ ...prev, caseMaterial: value }))
      }
    } else if (name === 'caseShape') {
      if (value === 'Custom...') {
        setShowCustomCaseShape(true)
        setFormData((prev) => ({ ...prev, caseShape: '' }))
      } else {
        setShowCustomCaseShape(false)
        setFormData((prev) => ({ ...prev, caseShape: value }))
      }
    } else if (name === 'strapMaterial') {
      if (value === 'Custom...') {
        setShowCustomStrapMaterial(true)
        setFormData((prev) => ({ ...prev, strapMaterial: '' }))
      } else {
        setShowCustomStrapMaterial(false)
        setFormData((prev) => ({ ...prev, strapMaterial: value }))
      }
    } else if (name === 'waterResistance') {
      if (value === 'Custom...') {
        setShowCustomWaterResistance(true)
        setFormData((prev) => ({ ...prev, waterResistance: '' }))
      } else {
        setShowCustomWaterResistance(false)
        setFormData((prev) => ({ ...prev, waterResistance: value }))
      }
    } else if (name === 'warrantyPeriod') {
      if (value === 'Custom...') {
        setShowCustomWarranty(true)
        setFormData((prev) => ({ ...prev, warrantyPeriod: '' }))
      } else {
        setShowCustomWarranty(false)
        setFormData((prev) => ({ ...prev, warrantyPeriod: value }))
      }
    } else {
      setFormData((prev) => ({
        ...prev,
        [name]: newValue,
      }))
    }

    // If checkbox checked and price changed, sync oldPrice
    if (name === 'price' && samePriceChecked) {
      setFormData((prev) => ({
        ...prev,
        oldPrice: newValue,
      }))
    }
  }

  const handleImagesChange = (newImages) => {
    setIsDirty(true)
    imagesOrderRef.current = Array.isArray(newImages) ? [...newImages] : []
    setFormData((prev) => ({
      ...prev,
      images: newImages,
    }))
  }

  const handleImageReorder = async (newImages) => {
    // Only auto-save in edit mode
    if (mode === 'edit' && product?._id) {
      try {
        await patchMutation.mutateAsync({
          id: product._id,
          data: { images: newImages }
        })
      } catch (err) {
        console.error('Failed to auto-save image order', err)
        setError('Failed to auto-save image order. Please try saving manually.')
      }
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (mode === 'view') {
      onClose()
      return
    }

    setError('')

    // Save custom options to localStorage so they immediately show up in dropdown lists
    saveCustomOption('brand', formData.brand)
    saveCustomOption('category', formData.category)
    saveCustomOption('dialColor', formData.dialColor)
    saveCustomOption('strapColor', formData.strapColor)
    saveCustomOption('gender', formData.gender)
    saveCustomOption('movement', formData.movement)
    saveCustomOption('caseMaterial', formData.caseMaterial)
    saveCustomOption('caseShape', formData.caseShape)
    saveCustomOption('strapMaterial', formData.strapMaterial)
    saveCustomOption('waterResistance', formData.waterResistance)
    saveCustomOption('warrantyPeriod', formData.warrantyPeriod)

    try {
      const usnsPayload = isUsnBrand(formData.brand)
        ? normalizeUsnList(formData.availableUsns)
        : []

      if (mode === 'create') {
        // Ensure oldPrice = price for new products
        const createData = {
          ...formData,
          title: formData.title || '',
          oldPrice: formData.oldPrice || formData.price || 0,
          availableUsns: usnsPayload,
        }
        if (!isUsnBrand(formData.brand)) delete createData.availableUsns
        await saveWithBrandSkuGuard(
          (data) =>
            saveWithInventoryGuard(
              (inner) => createMutation.mutateAsync(inner),
              data
            ),
          createData
        )
        onClose()
      } else if (mode === 'edit') {
        // Use ref so we always send user's last reorder (formData.images can be overwritten by sync effect).
        const orderedImages = Array.isArray(imagesOrderRef.current)
          ? imagesOrderRef.current.filter(Boolean)
          : Array.isArray(formData.images)
            ? formData.images.filter(Boolean)
            : []
        const payload = {
          ...formData,
          title: formData.title || '',
          images: orderedImages,
          samePriceChecked: samePriceChecked,
          availableUsns: usnsPayload,
        }

        // Remove read-only fields
        delete payload.brand
        delete payload.sku
        delete payload.image
        if (!isUsnBrand(displayProduct?.brand || formData.brand)) {
          delete payload.availableUsns
        }

        await saveWithBrandSkuGuard(
          (data) =>
            saveWithInventoryGuard(
              (inner) =>
                patchMutation.mutateAsync({ id: product._id, data: inner }),
              data
            ),
          payload
        )
        onClose()
      }
    } catch (error) {
      if (error?.cancelled) return
      setError(error.response?.data?.message || error.message || 'Failed to save product')
    }
  }

  const loading = createMutation.isLoading || patchMutation.isLoading
  const isViewMode = mode === 'view'

  return (
    <div className="mobile-modal-overlay" onClick={onClose}>
      <div className="mobile-modal-content" onClick={(e) => e.stopPropagation()}>
        <div className="mobile-modal-header">
          <h2>
            {mode === 'view' && 'View Product'}
            {mode === 'edit' && 'Edit Product'}
            {mode === 'create' && 'Create Product'}
          </h2>
          <button onClick={onClose} className="mobile-modal-close">×</button>
        </div>
        {mode === 'view' && boutiqueActivity}

        <form onSubmit={handleSubmit} className="mobile-modal-form">
          {error && <div className="mobile-error-message">{error}</div>}

          {/* Section Tabs */}
          <div className="mobile-modal-tabs">
            <button
              type="button"
              className={`mobile-tab ${activeSection === 'basic' ? 'active' : ''}`}
              onClick={() => setActiveSection('basic')}
            >
              Basic
            </button>
            <button
              type="button"
              className={`mobile-tab ${activeSection === 'details' ? 'active' : ''}`}
              onClick={() => setActiveSection('details')}
            >
              Details
            </button>
            <button
              type="button"
              className={`mobile-tab ${activeSection === 'image' ? 'active' : ''}`}
              onClick={() => setActiveSection('image')}
            >
              Image
            </button>
            {canEditSeo && (
              <button
                type="button"
                className={`mobile-tab ${activeSection === 'seo' ? 'active' : ''}`}
                onClick={() => setActiveSection('seo')}
              >
                SEO
              </button>
            )}
          </div>

          <div className="mobile-modal-body">
            {/* Basic Info Section */}
            {activeSection === 'basic' && (
              <div className="mobile-form-section">
                <div className="mobile-form-group">
                  <label>Brand</label>
                  {mode === 'create' ? (
                    <>
                      <select
                        name="brand"
                        value={showCustomBrand ? 'Custom...' : formData.brand}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        required
                        className="mobile-form-select"
                      >
                        <option value="">Select Brand</option>
                        {brandOptions
                          .map((brand) => (
                            <option key={brand} value={brand}>
                              {getDisplayBrand(brand)}
                            </option>
                          ))}
                      </select>
                      {showCustomBrand && (
                        <input
                          type="text"
                          placeholder="Enter custom brand..."
                          value={formData.brand}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, brand: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                          required
                        />
                      )}
                    </>
                  ) : (
                    <input
                      type="text"
                      name="brand"
                      value={getDisplayBrand(formData.brand)}
                      readOnly
                      disabled
                      className="mobile-form-input mobile-form-input-readonly"
                    />
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Title</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.title?.trim() || '—'}</div>
                  ) : (
                    <input
                      type="text"
                      name="title"
                      value={formData.title}
                      onChange={handleChange}
                      disabled={isBasicInfoReadOnly}
                      className="mobile-form-input"
                    />
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>SKU</label>
                  <input
                    type="text"
                    name="sku"
                    value={formData.sku}
                    onChange={handleChange}
                    disabled={isViewMode || (!isOwner && mode !== 'create')}
                    readOnly={isViewMode || (!isOwner && mode !== 'create')}
                    className={`mobile-form-input ${isViewMode || (!isOwner && mode !== 'create') ? 'mobile-form-input-readonly' : ''}`}
                  />
                </div>
                <div className="mobile-form-group">
                  <label>Category</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.category || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="category"
                        value={showCustomCategory ? 'Custom...' : formData.category}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Category</option>
                        {categoryOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomCategory && (
                        <input
                          type="text"
                          placeholder="Enter custom category..."
                          value={formData.category}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, category: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                          required
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Inventory</label>
                  <input
                    type="number"
                    name="inventory"
                    value={formData.inventory}
                    onChange={handleChange}
                    disabled={isBasicInfoReadOnly}
                    min="0"
                    className="mobile-form-input"
                  />
                </div>
                {isUsnBrand(formData.brand) && (
                  <div className="mobile-form-group">
                    <UsnListEditor
                      usns={formData.availableUsns}
                      disabled={isBasicInfoReadOnly || mode === 'view'}
                      classPrefix="mobile-form"
                      acquisitionByUsn={acquisitionByUsn}
                      onChange={(next) => {
                        setIsDirty(true)
                        setFormData((prev) => ({ ...prev, availableUsns: next }))
                      }}
                    />
                    {typeof onMarkUsnSold === 'function' && mode !== 'create' && (
                      <button
                        type="button"
                        onClick={onMarkUsnSold}
                        style={{
                          marginTop: '0.5rem',
                          border: '1px solid #0a1638',
                          background: '#fff',
                          color: '#0a1638',
                          borderRadius: 4,
                          padding: '0.4rem 0.75rem',
                          cursor: 'pointer',
                          fontSize: '13px',
                          fontWeight: 600,
                          width: '100%',
                        }}
                      >
                        Mark USN sold…
                      </button>
                    )}
                  </div>
                )}
                {isBasicInfoReadOnly ? (
                  <div className="mobile-form-group">
                    <label>Price</label>
                    <div className="mobile-view-value">
                      {formData.oldPrice && formData.oldPrice > formData.price ? (
                        <>
                          <span style={{ textDecoration: 'line-through', color: '#666', marginRight: '0.5rem' }}>
                            ₹{formData.oldPrice.toFixed(2)}
                          </span>
                          <span>₹{formData.price?.toFixed(2) || '0.00'}</span>
                        </>
                      ) : (
                        <span>₹{formData.price?.toFixed(2) || '0.00'}</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="mobile-pricing-stack">
                    <div className="mobile-form-group">
                      <label>Price (₹)</label>
                      <input
                        type="number"
                        name="price"
                        value={formData.price}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        min="0"
                        step="0.01"
                        className="mobile-form-input"
                      />
                    </div>
                    <div className="mobile-same-price-checkbox">
                      <input
                        type="checkbox"
                        id="mobileSamePriceCheckbox"
                        checked={samePriceChecked}
                        onChange={(e) => setSamePriceChecked(e.target.checked)}
                        disabled={isBasicInfoReadOnly}
                      />
                      <label htmlFor="mobileSamePriceCheckbox">
                        Old price same as price
                      </label>
                    </div>
                    <div className="mobile-form-group">
                      <label>Old Price (MRP) (₹)</label>
                      <input
                        type="number"
                        name="oldPrice"
                        value={formData.oldPrice}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly || samePriceChecked}
                        min="0"
                        step="0.01"
                        className="mobile-form-input"
                      />
                    </div>
                  </div>
                )}
                <div className="mobile-form-group">
                  <label>Description</label>
                  <textarea
                    name="description"
                    value={formData.description}
                    onChange={handleChange}
                    disabled={isBasicInfoReadOnly}
                    rows="4"
                    className="mobile-form-textarea"
                  />
                </div>
              </div>
            )}

            {/* Product Details Section */}
            {activeSection === 'details' && (
              <div className="mobile-form-section">
                <div className="mobile-form-group">
                  <label>Case Material</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.caseMaterial || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="caseMaterial"
                        value={showCustomCaseMaterial ? 'Custom...' : formData.caseMaterial}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Case Material</option>
                        {caseMaterialOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomCaseMaterial && (
                        <input
                          type="text"
                          placeholder="Enter custom case material..."
                          value={formData.caseMaterial}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, caseMaterial: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Dial Color</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.dialColor || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="dialColor"
                        value={showCustomDial ? 'Custom...' : formData.dialColor}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Dial Color</option>
                        {dialColors.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomDial && (
                        <input
                          type="text"
                          placeholder="Enter custom dial color..."
                          value={formData.dialColor}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, dialColor: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Water Resistance</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.waterResistance || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="waterResistance"
                        value={showCustomWaterResistance ? 'Custom...' : formData.waterResistance}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Water Resistance</option>
                        {waterResistanceOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomWaterResistance && (
                        <input
                          type="text"
                          placeholder="Enter custom water resistance..."
                          value={formData.waterResistance}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, waterResistance: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Warranty Period</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.warrantyPeriod || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="warrantyPeriod"
                        value={showCustomWarranty ? 'Custom...' : formData.warrantyPeriod}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Warranty Period</option>
                        {warrantyOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomWarranty && (
                        <input
                          type="text"
                          placeholder="Enter custom warranty period..."
                          value={formData.warrantyPeriod}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, warrantyPeriod: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Movement</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.movement || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="movement"
                        value={showCustomMovement ? 'Custom...' : formData.movement}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Movement</option>
                        {movementOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomMovement && (
                        <input
                          type="text"
                          placeholder="Enter custom movement..."
                          value={formData.movement}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, movement: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Gender</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.gender || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="gender"
                        value={showCustomGender ? 'Custom...' : formData.gender}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Gender</option>
                        {genderOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomGender && (
                        <input
                          type="text"
                          placeholder="Enter custom gender..."
                          value={formData.gender}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, gender: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Strap Color</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.strapColor || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="strapColor"
                        value={showCustomStrap ? 'Custom...' : formData.strapColor}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Strap Color</option>
                        {strapColors.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomStrap && (
                        <input
                          type="text"
                          placeholder="Enter custom strap color..."
                          value={formData.strapColor}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, strapColor: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Case Shape</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.caseShape || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="caseShape"
                        value={showCustomCaseShape ? 'Custom...' : formData.caseShape}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Case Shape</option>
                        {caseShapeOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomCaseShape && (
                        <input
                          type="text"
                          placeholder="Enter custom case shape..."
                          value={formData.caseShape}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, caseShape: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Case Size</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{displayProduct?.caseSize || '-'}</div>
                  ) : (
                    <input
                      type="text"
                      name="caseSize"
                      value={formData.caseSize}
                      onChange={handleChange}
                      disabled={isBasicInfoReadOnly}
                      className="mobile-form-input"
                    />
                  )}
                </div>
                <div className="mobile-form-group">
                  <label>Strap Material</label>
                  {isBasicInfoReadOnly ? (
                    <div className="mobile-view-value">{formData.strapMaterial || '-'}</div>
                  ) : (
                    <>
                      <select
                        name="strapMaterial"
                        value={showCustomStrapMaterial ? 'Custom...' : formData.strapMaterial}
                        onChange={handleChange}
                        disabled={isBasicInfoReadOnly}
                        className="mobile-form-input"
                      >
                        <option value="">Select Strap Material</option>
                        {strapMaterialOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      {showCustomStrapMaterial && (
                        <input
                          type="text"
                          placeholder="Enter custom strap material..."
                          value={formData.strapMaterial}
                          onChange={(e) => {
                            setIsDirty(true)
                            setFormData(prev => ({ ...prev, strapMaterial: e.target.value }))
                          }}
                          className="mobile-form-input"
                          style={{ marginTop: '8px' }}
                        />
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Image Section */}
            {activeSection === 'image' && (
              <div className="mobile-form-section">
                {isBasicInfoReadOnly ? (
                  <ImageGallery images={formData.images} product={displayProduct} />
                ) : (
                  <ImageManager
                    images={formData.images}
                    onChange={handleImagesChange}
                    onReorder={handleImageReorder}
                    disabled={isBasicInfoReadOnly}
                  />
                )}
              </div>
            )}

            {/* SEO Section */}
            {canEditSeo && activeSection === 'seo' && (
              <div className="mobile-form-section" style={{ padding: '4px' }}>
                <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '1.25rem', fontSize: '15px', fontWeight: 'bold', color: '#1e293b' }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ color: '#4a90e2' }}>
                    <circle cx="11" cy="11" r="8"></circle>
                    <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
                    <line x1="11" y1="8" x2="11" y2="14"></line>
                    <line x1="8" y1="11" x2="14" y2="11"></line>
                  </svg>
                  SEO & Search Engine Listing
                </h3>

                {/* Google Snippet Search Engine Listing Preview */}
                <div className="seo-google-preview" style={{
                  background: '#ffffff',
                  border: '1px solid #dadce0',
                  borderRadius: '8px',
                  padding: '12px',
                  marginBottom: '1.5rem',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                  fontFamily: 'arial, sans-serif'
                }}>
                  <div style={{ fontSize: '11px', color: '#202124', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <img 
                      src="https://i.ibb.co/2XHCWRL/samay-logo.png" 
                      alt="Favicon" 
                      style={{ width: '14px', height: '14px', borderRadius: '50%', objectFit: 'contain' }}
                    />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>samaywatch.com › products › {formData.brand?.toLowerCase() || 'watch'}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'flex-start' }}>
                    <div style={{ flex: 1 }}>
                      <div style={{
                        fontSize: '17px',
                        color: '#1a0dab',
                        lineHeight: '1.3',
                        marginBottom: '3px',
                        wordBreak: 'break-word'
                      }}>
                        {formData.seoTitle || formData.title || 'Exquisite Timepiece Title | Samay Watch'}
                      </div>
                      <div style={{
                        fontSize: '13px',
                        color: '#4d5156',
                        lineHeight: '1.5',
                        wordBreak: 'break-word'
                      }}>
                        {formData.seoDescription || formData.description || 'Discover our premium watch collection. Hand-crafted precision engineered timepieces.'}
                      </div>
                    </div>
                    {(formData.seoImage || formData.images?.[0]) && (
                      <img 
                        src={formData.seoImage || formData.images[0]} 
                        alt="Google Preview Thumbnail" 
                        style={{
                          width: '72px',
                          height: '72px',
                          borderRadius: '6px',
                          objectFit: 'contain',
                          border: '1px solid #f1f3f4',
                          background: '#f8fafc'
                        }}
                      />
                    )}
                  </div>
                </div>

                {/* Input Fields */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                  <div className="mobile-form-group">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <label style={{ fontWeight: '600', fontSize: '13px', color: '#475569' }}>SEO Page Title</label>
                      <span style={{ fontSize: '10px', color: (formData.seoTitle || '').length > 60 ? '#dc3545' : '#64748b' }}>
                        {(formData.seoTitle || '').length}/60 chars
                      </span>
                    </div>
                    {isViewMode ? (
                      <div className="mobile-view-value">
                        {formData.seoTitle || '-'}
                      </div>
                    ) : (
                      <input
                        type="text"
                        name="seoTitle"
                        placeholder="e.g. Rolex Submariner Luxury Watch | Samay Watch"
                        value={formData.seoTitle}
                        onChange={handleChange}
                        disabled={isViewMode}
                        className="mobile-form-input"
                        maxLength="70"
                      />
                    )}
                  </div>

                  <div className="mobile-form-group">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <label style={{ fontWeight: '600', fontSize: '13px', color: '#475569' }}>SEO Meta Description</label>
                      <span style={{ fontSize: '10px', color: (formData.seoDescription || '').length > 160 ? '#dc3545' : '#64748b' }}>
                        {(formData.seoDescription || '').length}/160 chars
                      </span>
                    </div>
                    {isViewMode ? (
                      <div className="mobile-view-value" style={{ minHeight: '60px', whiteSpace: 'pre-wrap' }}>
                        {formData.seoDescription || '-'}
                      </div>
                    ) : (
                      <textarea
                        name="seoDescription"
                        placeholder="e.g. Shop the elegant Rolex Submariner luxury watch featuring premium deep blue dial, precision automatic movement, and Pan India free delivery."
                        value={formData.seoDescription}
                        onChange={handleChange}
                        disabled={isViewMode}
                        maxLength="200"
                        rows="4"
                        className="mobile-form-input"
                        style={{
                          width: '100%',
                          padding: '0.75rem',
                          border: '1px solid #e2e8f0',
                          borderRadius: '8px',
                          fontSize: '0.95rem',
                          outline: 'none',
                          resize: 'vertical',
                          fontFamily: 'inherit'
                        }}
                      />
                    )}
                  </div>

                  <div className="mobile-form-group">
                    <label style={{ fontWeight: '600', fontSize: '13px', color: '#475569', marginBottom: '4px', display: 'block' }}>SEO Keywords (Comma Separated)</label>
                    {isViewMode ? (
                      <div className="mobile-view-value">
                        {formData.seoKeywords || '-'}
                      </div>
                    ) : (
                      <input
                        type="text"
                        name="seoKeywords"
                        placeholder="e.g. rolex, submariner, luxury watch"
                        value={formData.seoKeywords}
                        onChange={handleChange}
                        disabled={isViewMode}
                        className="mobile-form-input"
                      />
                    )}
                  </div>

                  <div className="mobile-form-group">
                    <label style={{ fontWeight: '600', fontSize: '13px', color: '#475569', marginBottom: '4px', display: 'block' }}>SEO Preview Image URL</label>
                    {isViewMode ? (
                      <div className="mobile-view-value" style={{ wordBreak: 'break-all' }}>
                        {formData.seoImage || '-'}
                      </div>
                    ) : (
                      <input
                        type="text"
                        name="seoImage"
                        placeholder="e.g. https://domain.com/seo-image.jpg (Defaults to first product image)"
                        value={formData.seoImage}
                        onChange={handleChange}
                        disabled={isViewMode}
                        className="mobile-form-input"
                      />
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Sticky Footer Actions */}
          <div className="mobile-modal-footer">
            <button type="button" onClick={onClose} className="mobile-modal-btn cancel">
              {isViewMode ? 'Close' : 'Cancel'}
            </button>
            {!isViewMode && (!isBasicInfoReadOnly || canEditSeo) && (
              <button type="submit" disabled={loading} className="mobile-modal-btn save">
                {loading ? 'Saving...' : 'Save'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}

export default MobileProductModal

