import { useState, useMemo, useContext } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'react-hot-toast'
import { AuthContext } from '../context/AuthContext'
import { useDebounce } from '../hooks/useDebounce'
import { useIsMobile } from '../hooks/useMediaQuery'
import { useProducts, useBrands, productKeys } from '../hooks/useProducts'
import { pullProductEnrichment, publishProduct } from '../services/productService'
import { getDisplayBrand } from '../utils/brandUtils'
import {
  approvePublishWithPriceGuard,
  confirmApproveGoLive,
} from '../utils/publishWithPriceGuard'
import {
  isEnrichableProduct,
  formatEnrichmentToast,
  formatEnrichmentErrorToast,
  formatEnrichmentErrorToast,
} from '../utils/enrichmentBrands'
import { getImageUrls, getThumbnailUrl } from '../utils/imageUtils'
import { canEditProducts as canEditProductsFor } from '../utils/roles'
import ProductThumbnail from '../components/ProductThumbnail'
import ProductModal from '../components/ProductModal'
import PaginationBar from '../components/PaginationBar'
import MobileHeader from '../components/mobile/MobileHeader'
import MobilePagination from '../components/mobile/MobilePagination'
import './NewListings.css'

const SHORT_DESCRIPTION_CHARS = 40

function countImages(product) {
  // Count only http(s) URLs — empty/garbage slots should not inflate the badge
  // or mark a listing "ready to confirm" when the gallery is effectively empty.
  const urls = getImageUrls(product).filter((u) => /^https?:\/\//i.test(u))
  if (urls.length > 0) return urls.length
  const legacy = getThumbnailUrl(product)
  if (legacy && /^https?:\/\//i.test(legacy)) return 1
  return 0
}

/** Chips for fields staff still need to fill in for a polished listing */
function getMissingFields(product) {
  const missing = []
  if (countImages(product) === 0) missing.push('images')
  const desc = (product.description || '').trim()
  if (desc.length < SHORT_DESCRIPTION_CHARS) missing.push('description')
  if (!(product.brand || '').trim()) missing.push('brand')
  if (!(product.sku || '').trim()) missing.push('sku')
  if (!product.price || Number(product.price) <= 0) missing.push('price')
  const hasSeo =
    (product.seoTitle || '').trim() && (product.seoDescription || '').trim()
  if (!hasSeo) missing.push('SEO')
  return missing
}

function isReadyToConfirm(product) {
  const title = (product?.title || '').trim()
  return Boolean(title) && countImages(product) > 0 && Number(product?.price) > 0
}

const NewListings = () => {
  const { user, logout } = useContext(AuthContext)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const isMobile = useIsMobile()
  const [filters, setFilters] = useState({
    search: '',
    brand: '',
    missingImages: false,
    missingDescription: false,
    // Default: show enriched unpublished rows staff can confirm first
    readyToConfirm: true,
    // Default: hide sold-out (INV 0); opt in via "Include zero stock"
    includeZeroStock: false,
    page: 1,
  })
  const [selectedProduct, setSelectedProduct] = useState(null)
  const [showModal, setShowModal] = useState(false)
  const [modalMode, setModalMode] = useState('edit')
  const [busyId, setBusyId] = useState(null)
  const [showMobileFilters, setShowMobileFilters] = useState(false)
  // Draft copy for the mobile filter sheet — committed only on Apply
  const [mobileDraftFilters, setMobileDraftFilters] = useState(null)

  const debouncedSearch = useDebounce(filters.search, 500)

  const queryFilters = useMemo(
    () => ({
      page: filters.page,
      limit: isMobile ? 20 : 50,
      isPublished: false,
      brand: filters.brand || undefined,
      search: debouncedSearch || undefined,
      missingImages: filters.missingImages ? '1' : undefined,
      missingDescription: filters.missingDescription ? '1' : undefined,
      readyToConfirm: filters.readyToConfirm ? '1' : undefined,
      // Default list: inventory > 0 (backend inStock); toggle opts out
      inStock: filters.includeZeroStock ? undefined : '1',
      sortBy: 'createdAt',
      sortOrder: 'desc',
    }),
    [
      filters.page,
      filters.brand,
      filters.missingImages,
      filters.missingDescription,
      filters.readyToConfirm,
      filters.includeZeroStock,
      debouncedSearch,
      isMobile,
    ]
  )

  const { data: productsData, isLoading } = useProducts(queryFilters)
  const { data: brandsData } = useBrands()

  // Client-side safety net until/alongside backend inStock (hides INV 0 on the page)
  const products = (productsData?.data || []).filter(
    (p) => filters.includeZeroStock || Number(p?.inventory) > 0
  )
  const pagination = productsData?.pagination || {
    page: 1,
    limit: isMobile ? 20 : 50,
    total: 0,
    pages: 0,
  }
  const listingMeta = productsData?.listingMeta || {
    unpublishedTotal: pagination.total,
    missingImagesCount: 0,
    readyToConfirmCount: 0,
  }

  const brands = useMemo(() => {
    const list = brandsData?.data || brandsData || []
    if (!Array.isArray(list) || list.length === 0) return []
    const first = list.find((b) => b != null)
    if (typeof first === 'string') {
      return list
        .filter((b) => typeof b === 'string' && b.trim())
        .sort((a, b) => a.localeCompare(b))
    }
    if (first && typeof first === 'object' && first.name) {
      return list
        .map((b) => b?.name)
        .filter((name) => typeof name === 'string' && name.trim())
        .sort((a, b) => a.localeCompare(b))
    }
    return []
  }, [brandsData])

  const role = user?.role?.toLowerCase() || ''
  const isOwner = role === 'owner'
  // Staff = all non-admin IMS users; store admins always edit/publish (API scopes brands)
  const canEdit = canEditProductsFor(user)
  const canPublish = canEdit
  const canEditSeo = isOwner || user?.canEditSeo !== false

  const hasActiveFilters =
    Boolean(filters.brand) ||
    filters.missingImages ||
    filters.missingDescription ||
    // readyToConfirm defaults on — only count as active when turned off or combined
    filters.readyToConfirm !== true ||
    filters.includeZeroStock ||
    Boolean(filters.search)

  const invalidateListings = () => {
    queryClient.invalidateQueries({ queryKey: productKeys.lists() })
  }

  const handleFilterChange = (key, value) => {
    setFilters((prev) => {
      const next = { ...prev, [key]: value, page: 1 }
      // Ready vs missing-images are mutually exclusive views
      if (key === 'readyToConfirm' && value) {
        next.missingImages = false
      }
      if (key === 'missingImages' && value) {
        next.readyToConfirm = false
      }
      return next
    })
  }

  const defaultFilters = {
    search: '',
    brand: '',
    missingImages: false,
    missingDescription: false,
    readyToConfirm: true,
    includeZeroStock: false,
    page: 1,
  }

  const clearFilters = () => {
    setFilters({ ...defaultFilters })
  }

  const openMobileFilters = () => {
    setMobileDraftFilters({ ...filters })
    setShowMobileFilters(true)
  }

  const closeMobileFilters = () => {
    setShowMobileFilters(false)
    setMobileDraftFilters(null)
  }

  const handleMobileDraftChange = (key, value) => {
    setMobileDraftFilters((prev) => {
      if (!prev) return prev
      const next = { ...prev, [key]: value, page: 1 }
      if (key === 'readyToConfirm' && value) {
        next.missingImages = false
      }
      if (key === 'missingImages' && value) {
        next.readyToConfirm = false
      }
      return next
    })
  }

  const applyMobileFilters = () => {
    if (!mobileDraftFilters) {
      closeMobileFilters()
      return
    }
    setFilters({
      search: mobileDraftFilters.search || '',
      brand: mobileDraftFilters.brand || '',
      missingImages: Boolean(mobileDraftFilters.missingImages),
      missingDescription: Boolean(mobileDraftFilters.missingDescription),
      readyToConfirm: Boolean(mobileDraftFilters.readyToConfirm),
      includeZeroStock: Boolean(mobileDraftFilters.includeZeroStock),
      page: 1,
    })
    closeMobileFilters()
  }

  const clearMobileFilters = () => {
    setFilters({ ...defaultFilters })
    setMobileDraftFilters({ ...defaultFilters })
    closeMobileFilters()
  }

  const handleEdit = (product) => {
    setSelectedProduct(product)
    setModalMode('edit')
    setShowModal(true)
  }

  const handleView = (product) => {
    setSelectedProduct(product)
    setModalMode('view')
    setShowModal(true)
  }

  const handleModalClose = () => {
    setShowModal(false)
    setSelectedProduct(null)
  }

  const handleGetDetails = async (product) => {
    if (!product?._id || !isEnrichableProduct(product)) return
    setBusyId(`scan-${product._id}`)
    try {
      const res = await pullProductEnrichment(product._id, { liveScrape: true })
      toast.success(formatEnrichmentToast(res))
      invalidateListings()
      if (showModal && selectedProduct?._id === product._id && res?.data?.product) {
        setSelectedProduct(res.data.product)
      }
    } catch (err) {
      toast.error(formatEnrichmentErrorToast(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleApprovePublish = async (product) => {
    if (!product?._id) return
    if (!confirmApproveGoLive(product)) return
    setBusyId(`pub-${product._id}`)
    try {
      const result = await approvePublishWithPriceGuard(product, publishProduct, {
        skipInitialConfirm: true,
      })
      if (result.cancelled || !result.published) return
      toast.success(result.response?.message || 'Listing published')
      invalidateListings()
      if (showModal && selectedProduct?._id === product._id) {
        handleModalClose()
      }
    } catch (err) {
      toast.error(
        err.response?.data?.message || err.message || 'Publish failed'
      )
    } finally {
      setBusyId(null)
    }
  }

  const formatCurrency = (value) =>
    new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0,
    }).format(value || 0)

  const loading = isLoading && products.length === 0

  const renderActionButtons = (product, { stacked = false } = {}) => {
    const enrichable = isEnrichableProduct(product)
    const scanning = busyId === `scan-${product._id}`
    const publishing = busyId === `pub-${product._id}`
    const ready = isReadyToConfirm(product)
    return (
      <div className={`nl-action-group${stacked ? ' stacked' : ''}`}>
        {canEdit ? (
          <button
            type="button"
            className="nl-edit-btn"
            onClick={() => handleEdit(product)}
          >
            Edit
          </button>
        ) : (
          <button
            type="button"
            className="nl-edit-btn secondary"
            onClick={() => handleView(product)}
          >
            View
          </button>
        )}
        {enrichable && canEdit && (
          <button
            type="button"
            className="nl-edit-btn scan"
            disabled={!!busyId}
            onClick={() => handleGetDetails(product)}
            aria-label={
              scanning ? 'Getting product details' : 'Get details from brand site'
            }
            title="Get details (does not publish)"
          >
            {scanning ? 'Getting…' : 'Get details'}
          </button>
        )}
        {canPublish && (
          <button
            type="button"
            className={`nl-edit-btn publish${ready ? ' emphasize' : ''}`}
            disabled={!!busyId}
            onClick={() => handleApprovePublish(product)}
            title="Approve & go live — sets isPublished immediately (sold-out OK)"
          >
            {publishing ? 'Publishing…' : 'Approve & go live'}
          </button>
        )}
      </div>
    )
  }

  const renderNeedsChips = (product) => {
    const missing = getMissingFields(product)
    const ready = isReadyToConfirm(product)
    return (
      <div className="nl-chips">
        {ready && missing.length === 0 ? (
          <span className="nl-chip ok">ready to confirm</span>
        ) : ready ? (
          <>
            <span className="nl-chip ok">ready to confirm</span>
            {missing.map((field) => (
              <span key={field} className={`nl-chip ${field}`}>
                {field}
              </span>
            ))}
          </>
        ) : missing.length === 0 ? (
          <span className="nl-chip ok">ready to publish*</span>
        ) : (
          missing.map((field) => (
            <span key={field} className={`nl-chip ${field}`}>
              {field}
            </span>
          ))
        )}
      </div>
    )
  }

  const filterControls = (
    <>
      <input
        type="text"
        placeholder="Search brand, SKU, title..."
        value={filters.search}
        onChange={(e) => handleFilterChange('search', e.target.value)}
        className="filter-input search-input"
      />
      <select
        value={filters.brand}
        onChange={(e) => handleFilterChange('brand', e.target.value)}
        className="filter-select"
      >
        <option value="">All Brands</option>
        {brands.map((brand) => (
          <option key={brand} value={brand}>
            {getDisplayBrand(brand)}
          </option>
        ))}
      </select>
      <label className={`filter-chip${filters.readyToConfirm ? ' active' : ''}`}>
        <input
          type="checkbox"
          checked={filters.readyToConfirm}
          onChange={(e) =>
            handleFilterChange('readyToConfirm', e.target.checked)
          }
        />
        Ready to confirm
      </label>
      <label className={`filter-toggle${filters.missingImages ? ' active' : ''}`}>
        <input
          type="checkbox"
          checked={filters.missingImages}
          onChange={(e) =>
            handleFilterChange('missingImages', e.target.checked)
          }
        />
        Missing images
      </label>
      <label className={`filter-toggle${filters.missingDescription ? ' active' : ''}`}>
        <input
          type="checkbox"
          checked={filters.missingDescription}
          onChange={(e) =>
            handleFilterChange('missingDescription', e.target.checked)
          }
        />
        Thin / missing description
      </label>
      <label className={`filter-toggle${filters.includeZeroStock ? ' active' : ''}`}>
        <input
          type="checkbox"
          checked={filters.includeZeroStock}
          onChange={(e) =>
            handleFilterChange('includeZeroStock', e.target.checked)
          }
        />
        Include zero stock
      </label>
      {hasActiveFilters && (
        <button type="button" className="nl-clear-filters" onClick={clearFilters}>
          Clear
        </button>
      )}
    </>
  )

  const countsBlock = (
    <div className="new-listings-counts">
      <button
        type="button"
        className={`count-item clickable${!filters.readyToConfirm && !filters.missingImages ? ' active' : ''}`}
        onClick={() =>
          setFilters((prev) => ({
            ...prev,
            readyToConfirm: false,
            missingImages: false,
            page: 1,
          }))
        }
      >
        <span className="count-value">{listingMeta.unpublishedTotal ?? 0}</span>
        <span className="count-label">Unpublished</span>
      </button>
      <button
        type="button"
        className={`count-item clickable ready${filters.readyToConfirm ? ' active' : ''}`}
        onClick={() => handleFilterChange('readyToConfirm', !filters.readyToConfirm)}
      >
        <span className="count-value">{listingMeta.readyToConfirmCount ?? 0}</span>
        <span className="count-label">Ready to confirm</span>
      </button>
      <button
        type="button"
        className={`count-item clickable${filters.missingImages ? ' active' : ''}`}
        onClick={() => handleFilterChange('missingImages', !filters.missingImages)}
      >
        <span className="count-value">{listingMeta.missingImagesCount ?? 0}</span>
        <span className="count-label">Missing images</span>
      </button>
      <div className="count-item">
        <span className="count-value">{pagination.total ?? 0}</span>
        <span className="count-label">Showing</span>
      </div>
    </div>
  )

  const productModal = showModal ? (
    <ProductModal
      product={selectedProduct}
      mode={modalMode}
      onClose={handleModalClose}
      onSave={() => {
        handleModalClose()
        invalidateListings()
      }}
      brands={brands}
      isOwner={isOwner}
      canEditSeo={canEditSeo}
      canPublish={canPublish}
      onGetDetails={
        selectedProduct &&
        isEnrichableProduct(selectedProduct) &&
        canEdit
          ? () => handleGetDetails(selectedProduct)
          : undefined
      }
      onApprovePublish={
        canPublish && selectedProduct
          ? () => handleApprovePublish(selectedProduct)
          : undefined
      }
      enrichmentBusy={busyId}
    />
  ) : null

  // —— Mobile layout (card stack) ——
  if (isMobile) {
    return (
      <div className="new-listings-page mobile">
        <MobileHeader
          user={user}
          onLogout={logout}
          onCreateProduct={() => navigate('/dashboard')}
          onExportCSV={() => {}}
          onImportCSV={() => {}}
        />
        <div className="nl-mobile-top">
          <button
            type="button"
            className="nl-mobile-back"
            onClick={() => navigate('/dashboard')}
          >
            ← Dashboard
          </button>
          <h1>New listings</h1>
          <p>Fill official info, then Approve &amp; go live</p>
        </div>

        {countsBlock}

        <div className="nl-mobile-search-row">
          <input
            type="search"
            placeholder="Search brand, SKU, title..."
            value={filters.search}
            onChange={(e) => handleFilterChange('search', e.target.value)}
            className="filter-input search-input"
          />
          <button
            type="button"
            className={`nl-mobile-filter-btn${hasActiveFilters ? ' active' : ''}`}
            onClick={openMobileFilters}
          >
            Filters
          </button>
        </div>

        {filters.readyToConfirm && (
          <div className="nl-active-pill-row">
            <span className="nl-active-pill">Ready to confirm</span>
            <button type="button" onClick={() => handleFilterChange('readyToConfirm', false)}>
              ×
            </button>
          </div>
        )}

        <div className="nl-mobile-list">
          {loading ? (
            <div className="new-listings-loading">Loading...</div>
          ) : products.length === 0 ? (
            <div className="new-listings-empty">
              No unpublished products match these filters.
            </div>
          ) : (
            products.map((product, index) => {
              const serial =
                (pagination.page - 1) * pagination.limit + index + 1
              const imgCount = countImages(product)
              const ready = isReadyToConfirm(product)
              return (
                <article
                  key={product._id}
                  className={`nl-mobile-card${ready ? ' ready' : ''}`}
                >
                  <div className="nl-mobile-card-top">
                    <ProductThumbnail
                      product={product}
                      alt={product.title || product.brand || 'Product'}
                      size={64}
                      onClick={() => handleView(product)}
                    />
                    <div className="nl-mobile-card-info">
                      <div className="nl-mobile-card-brand">
                        <span className="nl-serial">#{serial}</span>{' '}
                        {getDisplayBrand(product.brand) || '—'}
                      </div>
                      <div className="nl-mobile-card-sku">{product.sku || '—'}</div>
                      <div className="nl-mobile-card-title">
                        {product.title || (
                          <span className="nl-muted">No title</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="nl-mobile-card-meta">
                    <span>Inv {product.inventory ?? 0}</span>
                    <span>{formatCurrency(product.price)}</span>
                    <span className={imgCount === 0 ? 'nl-img-count empty' : ''}>
                      {imgCount} img{imgCount === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="nl-mobile-card-needs">{renderNeedsChips(product)}</div>
                  <div className="nl-mobile-card-actions">
                    {renderActionButtons(product, { stacked: true })}
                  </div>
                </article>
              )
            })
          )}
        </div>

        {pagination.pages > 0 && !showMobileFilters && (
          <MobilePagination
            page={pagination.page}
            totalPages={pagination.pages}
            onPageChange={(page) => setFilters((prev) => ({ ...prev, page }))}
          />
        )}

        {showMobileFilters && mobileDraftFilters && (
          <div
            className="nl-filter-sheet-overlay"
            onClick={closeMobileFilters}
          >
            <div
              className="nl-filter-sheet"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="nl-filter-sheet-header">
                <h2>Filters</h2>
                <button type="button" onClick={closeMobileFilters}>
                  ×
                </button>
              </div>
              <div className="nl-filter-sheet-body">
                <input
                  type="search"
                  placeholder="Search brand, SKU, title..."
                  value={mobileDraftFilters.search}
                  onChange={(e) =>
                    handleMobileDraftChange('search', e.target.value)
                  }
                  className="filter-input search-input"
                />
                <select
                  value={mobileDraftFilters.brand}
                  onChange={(e) =>
                    handleMobileDraftChange('brand', e.target.value)
                  }
                  className="filter-select"
                >
                  <option value="">All Brands</option>
                  {brands.map((brand) => (
                    <option key={brand} value={brand}>
                      {getDisplayBrand(brand)}
                    </option>
                  ))}
                </select>
                <label
                  className={`filter-chip${mobileDraftFilters.readyToConfirm ? ' active' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={mobileDraftFilters.readyToConfirm}
                    onChange={(e) =>
                      handleMobileDraftChange(
                        'readyToConfirm',
                        e.target.checked
                      )
                    }
                  />
                  Ready to confirm
                </label>
                <label
                  className={`filter-toggle${mobileDraftFilters.missingImages ? ' active' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={mobileDraftFilters.missingImages}
                    onChange={(e) =>
                      handleMobileDraftChange(
                        'missingImages',
                        e.target.checked
                      )
                    }
                  />
                  Missing images
                </label>
                <label
                  className={`filter-toggle${mobileDraftFilters.missingDescription ? ' active' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={mobileDraftFilters.missingDescription}
                    onChange={(e) =>
                      handleMobileDraftChange(
                        'missingDescription',
                        e.target.checked
                      )
                    }
                  />
                  Thin / missing description
                </label>
                <label
                  className={`filter-toggle${mobileDraftFilters.includeZeroStock ? ' active' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={mobileDraftFilters.includeZeroStock}
                    onChange={(e) =>
                      handleMobileDraftChange(
                        'includeZeroStock',
                        e.target.checked
                      )
                    }
                  />
                  Include zero stock
                </label>
                <p className="nl-filter-sheet-hint">
                  Default list is inventory &gt; 0. Check &quot;Include zero
                  stock&quot; to see sold-out rows.
                </p>
              </div>
              <div className="nl-filter-sheet-footer">
                <button
                  type="button"
                  className="nl-clear-filters"
                  onClick={clearMobileFilters}
                >
                  Clear all
                </button>
                <button
                  type="button"
                  className="nl-edit-btn publish"
                  onClick={applyMobileFilters}
                >
                  Apply
                </button>
              </div>
            </div>
          </div>
        )}

        {productModal}
      </div>
    )
  }

  // —— Desktop / tablet ——
  return (
    <div className="new-listings-page">
      <div className="new-listings-header">
        <div className="breadcrumb">
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="breadcrumb-link"
          >
            Dashboard
          </button>
          <span className="breadcrumb-separator">›</span>
          <span className="breadcrumb-current">New listings</span>
        </div>
        <div className="page-title-section">
          <h1>New listings</h1>
          <p className="page-subtitle">
            Products not live on the storefront — enrich first, then Approve &amp; go live
          </p>
        </div>
        <div className="header-actions">
          <button
            type="button"
            onClick={() => navigate('/enrichment-status')}
            className="btn-back"
            style={{ background: '#0f172a' }}
          >
            Enrichment status
          </button>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="btn-back"
          >
            ← Back to Dashboard
          </button>
        </div>
      </div>

      {countsBlock}

      <div className="new-listings-filters">
        <div className="filters-row">{filterControls}</div>
      </div>

      <div className="new-listings-table-wrap">
        {loading ? (
          <div className="new-listings-loading">Loading...</div>
        ) : products.length === 0 ? (
          <div className="new-listings-empty">
            No unpublished products match these filters.
          </div>
        ) : (
          <div className="new-listings-table">
            <div className="nl-table-header">
              <div className="nl-cell image">Image</div>
              <div className="nl-cell brand">Brand</div>
              <div className="nl-cell sku">SKU</div>
              <div className="nl-cell title">Title</div>
              <div className="nl-cell inventory">Inv</div>
              <div className="nl-cell price">Price</div>
              <div className="nl-cell imgs">Imgs</div>
              <div className="nl-cell missing">Needs</div>
              <div className="nl-cell actions">Actions</div>
            </div>
            <div className="nl-table-body">
              {products.map((product, index) => {
                const imgCount = countImages(product)
                const serial =
                  (pagination.page - 1) * pagination.limit + index + 1
                const ready = isReadyToConfirm(product)
                return (
                  <div
                    key={product._id}
                    className={`nl-table-row${ready ? ' ready' : ''}`}
                  >
                    <div className="nl-cell image">
                      <ProductThumbnail
                        product={product}
                        alt={product.title || product.brand || 'Product'}
                        size={44}
                        onClick={() => handleView(product)}
                      />
                    </div>
                    <div className="nl-cell brand" title={product.brand}>
                      {getDisplayBrand(product.brand) || '—'}
                    </div>
                    <div className="nl-cell sku" title={product.sku}>
                      {product.sku || '—'}
                    </div>
                    <div className="nl-cell title" title={product.title || ''}>
                      <span className="nl-serial">{serial}.</span>{' '}
                      {product.title || (
                        <span className="nl-muted">No title</span>
                      )}
                    </div>
                    <div className="nl-cell inventory">
                      {product.inventory ?? 0}
                    </div>
                    <div className="nl-cell price">
                      {formatCurrency(product.price)}
                    </div>
                    <div className="nl-cell imgs">
                      <span
                        className={
                          imgCount === 0 ? 'nl-img-count empty' : 'nl-img-count'
                        }
                      >
                        {imgCount}
                      </span>
                    </div>
                    <div className="nl-cell missing">{renderNeedsChips(product)}</div>
                    <div className="nl-cell actions">
                      {renderActionButtons(product)}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {pagination.pages > 0 && (
        <PaginationBar
          page={pagination.page}
          pages={pagination.pages}
          total={pagination.total}
          limit={pagination.limit}
          onPageChange={(page) =>
            setFilters((prev) => ({ ...prev, page }))
          }
        />
      )}

      <p className="nl-footnote">
        <strong>Ready to confirm</strong> = unpublished with a title, at least one
        image, and a selling price &gt; ₹0 (batch enrichment applied). List defaults to{' '}
        <strong>inventory &gt; 0</strong> — use <strong>Include zero stock</strong> to see
        sold-out rows. Use <strong>Approve &amp; go live</strong> (owner/admin/staff) to
        publish. <strong>Get details</strong> fills empty fields only and never publishes
        (scrape ≠ approve; staff data wins). Rows without enrichment stay blank until
        you pull details or a batch is applied.
      </p>

      {productModal}
    </div>
  )
}

export default NewListings
