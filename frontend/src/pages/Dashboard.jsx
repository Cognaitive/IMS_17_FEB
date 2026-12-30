import { useState, useMemo, useContext, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'react-hot-toast'
import { useDebounce } from '../hooks/useDebounce'
import { useIsMobile } from '../hooks/useMediaQuery'
import { AuthContext } from '../context/AuthContext'
import ImsHeaderActions from '../components/ImsHeaderActions'
import { getDisplayBrand } from '../utils/brandUtils'
import { canEditProducts as canEditProductsFor, isStoreAdmin } from '../utils/roles'
import { isUsnBrand } from '../utils/usn'
import {
  isEnrichableProduct,
  formatEnrichmentToast,
  formatEnrichmentErrorToast,
} from '../utils/enrichmentBrands'
import {
  useProducts,
  useDeleteProduct,
  usePatchProduct,
  usePatchProductsBulk,
  useDeleteProductsBulk,
  productKeys,
} from '../hooks/useProducts'
import { useDashboardStats } from '../hooks/useDashboard'
import {
  getProduct,
  pullProductEnrichment,
  publishProduct,
  reportProductMismatch,
} from '../services/productService'
import MismatchReportModal from '../components/MismatchReportModal'
import MarkUsnSoldModal from '../components/MarkUsnSoldModal'
import { saveWithInventoryGuard } from '../utils/saveWithInventoryGuard'
import { saveWithBrandSkuGuard } from '../utils/saveWithBrandSkuGuard'
import {
  approvePublishWithPriceGuard,
  confirmApproveGoLive,
} from '../utils/publishWithPriceGuard'
import { exportToCSV } from '../services/exportService'
import InventoryTable from '../components/InventoryTable'
import StatsCards from '../components/StatsCards'
import ProductModal from '../components/ProductModal'
import DeleteConfirmModal from '../components/DeleteConfirmModal'
import BulkActions from '../components/BulkActions'
import ExportModal from '../components/ExportModal'
import ImportModal from '../components/ImportModal'
import BrandSummaryBar from '../components/BrandSummaryBar'
import PaginationBar from '../components/PaginationBar'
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
} from '../constants/productOptions'
// Mobile components
import MobileHeader from '../components/mobile/MobileHeader'
import MobileStatsBar from '../components/mobile/MobileStatsBar'
import MobileSearchBar from '../components/mobile/MobileSearchBar'
import MobileProductList from '../components/mobile/MobileProductList'
import MobileFAB from '../components/mobile/MobileFAB'
import MobileFilterSheet from '../components/mobile/MobileFilterSheet'
import MobileProductModal from '../components/mobile/MobileProductModal'
import MobileActionSheet from '../components/mobile/MobileActionSheet'
import MobileSelectionBar from '../components/mobile/MobileSelectionBar'
import MobilePagination from '../components/mobile/MobilePagination'
import ImsPageTabs from './dashboard/ImsPageTabs'
import BoutiqueWorkspace, { BoutiqueProductActivity } from './dashboard/BoutiqueWorkspace'
import BoutiqueBootstrap from '../boutique/BoutiqueBootstrap'
import './Dashboard.css'
import './MobileDashboard.css'
import './dashboard/BoutiqueWorkspace.css'

const Dashboard = () => {
  const { user, logout } = useContext(AuthContext)
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const isMobile = useIsMobile()
  const pageView = searchParams.get('view') || 'inventory'
  const owner = isStoreAdmin(user)
  const activeView = owner
    ? (pageView === 'boutique' || pageView === 'customers' ? 'boutique' : 'inventory')
    : (pageView === 'boutique' || pageView === 'customers' ? 'customers' : 'inventory')
  const queryClient = useQueryClient()
  const [filters, setFilters] = useState({
    brand: '',
    search: '',
    page: 1,
    startDate: '',
    endDate: '',
    sortBy: 'createdAt',
    sortOrder: 'desc',
  })
  const [selectedProduct, setSelectedProduct] = useState(null)
  const [showModal, setShowModal] = useState(false)
  const [showFilterSheet, setShowFilterSheet] = useState(false)
  const [modalMode, setModalMode] = useState('view') // view, edit, create
  // Mobile action sheet
  const [showActionSheet, setShowActionSheet] = useState(false)
  const [actionSheetProduct, setActionSheetProduct] = useState(null)
  // Shared delete confirmation modal
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [deleteProduct, setDeleteProduct] = useState(null)
  // Bulk selection state
  const [selectedIds, setSelectedIds] = useState(new Set())
  const [showExportModal, setShowExportModal] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [enrichmentBusy, setEnrichmentBusy] = useState(null)
  const [bulkProgress, setBulkProgress] = useState(null)
  const [mismatchProduct, setMismatchProduct] = useState(null)
  const [mismatchSubmitting, setMismatchSubmitting] = useState(false)
  const [showMarkUsnSold, setShowMarkUsnSold] = useState(false)
  const [markUsnProduct, setMarkUsnProduct] = useState(null)

  // Debounce search input (500ms)
  const debouncedSearch = useDebounce(filters.search, 500)

  // Build query filters
  const pageSize = isMobile ? 10 : 50
  const queryFilters = useMemo(() => ({
    page: filters.page,
    limit: pageSize,
    brand: filters.brand || undefined,
    search: debouncedSearch || undefined,
    startDate: filters.startDate || undefined,
    endDate: filters.endDate || undefined,
    sortBy: filters.sortBy || undefined,
    sortOrder: filters.sortOrder || undefined,
  }), [filters.page, filters.brand, debouncedSearch, filters.startDate, filters.endDate, filters.sortBy, filters.sortOrder, pageSize])

  // React Query hooks - automatic caching, background refetching
  const { data: productsData, isLoading: productsLoading } = useProducts(queryFilters)
  // Fetch all products to get complete brand list (no filters)
  const { data: allProductsData } = useProducts({ limit: 10000 })
  const { data: statsData, isLoading: statsLoading, isError: statsError, error: statsErrorObj } = useDashboardStats()
  const deleteProductMutation = useDeleteProduct()
  const patchProductMutation = usePatchProduct()
  const patchProductsBulkMutation = usePatchProductsBulk()
  const deleteProductsBulkMutation = useDeleteProductsBulk()

  // Extract data with safe defaults
  const products = productsData?.data || []
  const pagination = productsData?.pagination || { page: 1, limit: pageSize, total: 0, pages: 0 }
  const allProducts = allProductsData?.data || []

  // Build brands dynamically from products
  const brands = useMemo(() => {
    return allProducts
      .map(p => p.brand)
      .filter(Boolean)          // remove null/undefined
      .map(b => b.trim())       // remove spaces
      .filter(b => b.length)    // remove empty strings
      .filter((b, i, a) => a.indexOf(b) === i) // unique
      .sort((a, b) => a.localeCompare(b))
  }, [allProducts])
  // Always provide a stats object so KPI cards never disappear (prevents "nothing shows")
  const stats = statsData?.data || {
    totalProducts: 0,
    totalStock: 0,
    totalStoreValue: 0,
    outOfStockCount: 0,
  }
  if (statsError) {
    console.error('Dashboard stats failed:', statsErrorObj)
  }

  const handleFilterChange = (key, value) => {
    setFilters((prev) => {
      if (prev[key] === value) return prev
      return {
        ...prev,
        [key]: value,
        page: 1, // Reset to first page on filter change
      }
    })
  }

  const handlePageChange = (newPage) => {
    setFilters((prev) => ({ ...prev, page: newPage }))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleLoadMore = () => {
    if (pagination.page < pagination.pages) {
      handlePageChange(pagination.page + 1)
    }
  }

  const handleClearFilters = () => {
    setFilters({
      brand: '',
      search: '',
      page: 1,
      startDate: '',
      endDate: '',
      sortBy: 'createdAt',
      sortOrder: 'desc',
    })
  }

  const handleClearDateRange = () => {
    setFilters((prev) => {
      if (!prev.startDate && !prev.endDate) return prev
      return { ...prev, startDate: '', endDate: '', page: 1 }
    })
  }

  const hasDateRange = !!(filters.startDate || filters.endDate)

  const hasActiveFilters = useMemo(() => {
    return !!(
      filters.brand ||
      filters.search ||
      filters.startDate ||
      filters.endDate ||
      filters.sortBy !== 'createdAt' ||
      filters.sortOrder !== 'desc'
    )
  }, [filters.brand, filters.search, filters.startDate, filters.endDate, filters.sortBy, filters.sortOrder])

  const role = user?.role?.toLowerCase() || ''
  const isOwner = role === 'owner'
  const canEditSeo = isOwner || user?.canEditSeo !== false
  // Staff = all non-admin IMS users; store admins always edit/publish
  const canEditProducts = canEditProductsFor(user)
  const canPublish = canEditProducts

  const handleGetDetails = async (product) => {
    if (!product?._id || !isEnrichableProduct(product) || !canEditProducts) return
    setEnrichmentBusy(`scan-${product._id}`)
    try {
      const res = await pullProductEnrichment(product._id, { liveScrape: true })
      toast.success(formatEnrichmentToast(res))
      queryClient.invalidateQueries({ queryKey: productKeys.lists() })
      if (showModal && selectedProduct?._id === product._id && res?.data?.product) {
        setSelectedProduct(res.data.product)
      }
    } catch (err) {
      toast.error(formatEnrichmentErrorToast(err))
    } finally {
      setEnrichmentBusy(null)
    }
  }

  const handleApprovePublish = async (product) => {
    if (!product?._id || !canPublish) return
    if (!confirmApproveGoLive(product)) return
    setEnrichmentBusy(`pub-${product._id}`)
    try {
      const result = await approvePublishWithPriceGuard(product, publishProduct, {
        skipInitialConfirm: true,
      })
      if (result.cancelled || !result.published) return
      toast.success(result.response?.message || 'Listing published')
      queryClient.invalidateQueries({ queryKey: productKeys.lists() })
      if (
        showModal &&
        selectedProduct?._id === product._id &&
        result.response?.data?.product
      ) {
        setSelectedProduct(result.response.data.product)
      }
    } catch (err) {
      toast.error(
        err.response?.data?.message || err.message || 'Publish failed'
      )
    } finally {
      setEnrichmentBusy(null)
    }
  }

  /** Selected rows on the current page only (header select-all is page-scoped). */
  const selectedOnPage = useMemo(
    () => products.filter((p) => selectedIds.has(p._id)),
    [products, selectedIds]
  )

  const handleBulkGetDetails = async () => {
    if (!canEditProducts || enrichmentBusy) return
    const offPage = selectedIds.size - selectedOnPage.length
    const targets = selectedOnPage.filter(isEnrichableProduct)
    const skippedBrand = selectedOnPage.length - targets.length

    if (!targets.length) {
      toast.error(
        skippedBrand
          ? 'None of the selected products on this page support Get details'
          : 'Select enrichable products on this page first'
      )
      return
    }

    const notes = []
    if (skippedBrand) {
      notes.push(`${skippedBrand} skipped (brand not enrichable)`)
    }
    if (offPage > 0) {
      notes.push(
        `${offPage} selected off this page ignored — select-all is this page only`
      )
    }
    const noteBlock = notes.length ? `\n\n${notes.join('\n')}` : ''
    // Parallel live scrapes; each request has a hard timeout so slow Longines
    // chains cannot block the whole pool forever.
    const BULK_ENRICH_CONCURRENCY = 8
    if (
      !window.confirm(
        `Get details for ${targets.length} product(s)?\n\nRuns up to ${BULK_ENRICH_CONCURRENCY} at a time (live scrape, ~55s timeout each). Does not publish.${noteBlock}`
      )
    ) {
      return
    }

    setEnrichmentBusy('bulk-enrich')
    let ok = 0
    let unchanged = 0
    let fail = 0
    let done = 0
    let timedOut = 0
    const failures = []
    const inFlight = new Map()
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const isTimeoutErr = (err) => {
      const code = err?.code
      const msg = String(err?.message || '')
      return (
        code === 'ECONNABORTED' ||
        code === 'ETIMEDOUT' ||
        err?.name === 'CanceledError' ||
        /timeout/i.test(msg)
      )
    }
    const isRetryable = (err) => {
      if (isTimeoutErr(err)) return false
      const status = err?.response?.status
      return status === 502 || status === 503
    }
    const publishProgress = () => {
      const current = [...inFlight.values()].slice(0, 4).join(', ')
      setBulkProgress({
        type: 'enrich',
        label: 'Get details',
        done,
        total: targets.length,
        inFlight: inFlight.size,
        timedOut,
        current: current || undefined,
      })
    }
    const enrichOne = async (product) => {
      const skuLabel = product.sku || product._id
      const maxAttempts = 2
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const res = await pullProductEnrichment(product._id, {
            liveScrape: true,
          })
          const fillCount =
            res?.data?.fillCount ?? res?.data?.fill?.length ?? 0
          if (fillCount > 0) ok += 1
          else unchanged += 1
          queryClient.invalidateQueries({ queryKey: productKeys.lists() })
          return
        } catch (err) {
          if (attempt < maxAttempts && isRetryable(err)) {
            await sleep(400 * attempt)
            continue
          }
          fail += 1
          if (isTimeoutErr(err)) timedOut += 1
          const reason = isTimeoutErr(err)
            ? 'timed out'
            : formatEnrichmentErrorToast(err)
          failures.push(`${skuLabel}: ${reason}`)
          return
        }
      }
    }
    try {
      let nextIndex = 0
      const workerCount = Math.min(BULK_ENRICH_CONCURRENCY, targets.length)
      const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
          const i = nextIndex++
          if (i >= targets.length) return
          const product = targets[i]
          const skuLabel = product.sku || product._id
          inFlight.set(product._id, skuLabel)
          publishProgress()
          await enrichOne(product)
          inFlight.delete(product._id)
          done += 1
          publishProgress()
        }
      })
      await Promise.all(workers)
      queryClient.invalidateQueries({ queryKey: productKeys.lists() })
      const parts = [`${ok} filled`]
      if (unchanged) parts.push(`${unchanged} already complete`)
      if (fail) parts.push(`${fail} failed`)
      const summary = `Get details finished: ${parts.join(', ')}`
      if (fail === 0) {
        toast.success(summary)
      } else {
        const sample = failures.slice(0, 5).join(' · ')
        const more =
          failures.length > 5 ? ` · +${failures.length - 5} more` : ''
        toast.error(`${summary}${sample ? ` — ${sample}${more}` : ''}`)
      }
    } finally {
      setEnrichmentBusy(null)
      setBulkProgress(null)
    }
  }

  const handleBulkApprove = async () => {
    if (!canPublish || enrichmentBusy) return
    const offPage = selectedIds.size - selectedOnPage.length
    const targets = selectedOnPage.filter((p) => !p.isPublished)

    if (!targets.length) {
      toast.error(
        selectedOnPage.length
          ? 'All selected products on this page are already published'
          : 'Select unpublished products on this page first'
      )
      return
    }

    const notes = []
    if (offPage > 0) {
      notes.push(
        `${offPage} selected off this page ignored — select-all is this page only`
      )
    }
    const noteBlock = notes.length ? `\n\n${notes.join('\n')}` : ''
    if (
      !window.confirm(
        `Approve & go live for ${targets.length} product(s)?\n\nRequires title, image, and price > ₹0 (sold-out OK). Price anomalies still ask per product.${noteBlock}`
      )
    ) {
      return
    }

    setEnrichmentBusy('bulk-approve')
    let ok = 0
    let fail = 0
    let cancelled = 0
    try {
      for (let i = 0; i < targets.length; i++) {
        const product = targets[i]
        setBulkProgress({
          type: 'approve',
          label: 'Approve',
          done: i,
          total: targets.length,
          current: product.sku || product._id,
        })
        try {
          const result = await approvePublishWithPriceGuard(
            product,
            publishProduct,
            { skipInitialConfirm: true }
          )
          if (result.cancelled) cancelled += 1
          else if (result.published) ok += 1
          else fail += 1
        } catch {
          fail += 1
        }
        setBulkProgress({
          type: 'approve',
          label: 'Approve',
          done: i + 1,
          total: targets.length,
          current: product.sku || product._id,
        })
      }
      queryClient.invalidateQueries({ queryKey: productKeys.lists() })
      const bits = [`${ok} published`]
      if (cancelled) bits.push(`${cancelled} skipped`)
      if (fail) bits.push(`${fail} failed`)
      if (fail) toast.error(`Approve finished: ${bits.join(', ')}`)
      else toast.success(`Approve finished: ${bits.join(', ')}`)
    } finally {
      setEnrichmentBusy(null)
      setBulkProgress(null)
    }
  }

  const handleOpenMismatchReport = (product) => {
    if (!product?._id || !canEditProducts) return
    setMismatchProduct(product)
  }

  const formatMismatchProposal = (proposal) => {
    if (!proposal) return ''
    const bits = []
    if (proposal.imageCount) bits.push(`${proposal.imageCount} image(s)`)
    if (proposal.title) bits.push(`title: ${proposal.title}`)
    if (proposal.price != null) bits.push(`price: ₹${proposal.price}`)
    return bits.join(' · ') || (proposal.fill || []).join(', ')
  }

  const handleSubmitMismatchReport = async ({ url, note, product }) => {
    if (!product?._id || !canEditProducts) return
    setMismatchSubmitting(true)
    setEnrichmentBusy(`mismatch-${product._id}`)
    try {
      let res = await reportProductMismatch(product._id, { url, note })
      if (res?.needsConfirm) {
        const label = product.sku || product.title || 'this listing'
        const summary = formatMismatchProposal(res?.data?.proposal)
        const ok = window.confirm(
          `Apply mismatch fix to live listing "${label}"?\n\n${summary || 'Update images/title/price from competitor PDP.'}\n\nThis overwrites current gallery/fields on the storefront.`
        )
        if (!ok) {
          toast(
            'Proposal saved to Mismatch queue — confirm later from there if needed'
          )
          return
        }
        res = await reportProductMismatch(product._id, {
          url,
          note,
          confirm: true,
          reportId: res?.data?.reportId,
        })
      }
      toast.success(res?.message || 'Mismatch fix applied')
      setMismatchProduct(null)
      queryClient.invalidateQueries({ queryKey: productKeys.lists() })
      if (showModal && selectedProduct?._id === product._id && res?.data?.product) {
        setSelectedProduct(res.data.product)
      }
    } catch (err) {
      toast.error(
        err.response?.data?.message || err.message || 'Mismatch report failed'
      )
    } finally {
      setMismatchSubmitting(false)
      setEnrichmentBusy(null)
    }
  }

  // Helper to extract unique custom options dynamically from all products in the database
  const getDynamicOptions = (field, defaultOptions) => {
    const defaultSet = new Set(defaultOptions.map(c => c.toLowerCase()))
    const uniqueValues = new Set()
    allProducts.forEach(p => {
      if (p[field] && typeof p[field] === 'string' && p[field].trim()) {
        const trimmed = p[field].trim()
        if (!defaultSet.has(trimmed.toLowerCase())) {
          uniqueValues.add(trimmed)
        }
      }
    })
    return Array.from(uniqueValues).sort((a, b) => a.localeCompare(b))
  }

  const dynamicCategories = useMemo(() => getDynamicOptions('category', CATEGORY_OPTIONS), [allProducts])
  const dynamicDialColors = useMemo(() => getDynamicOptions('dialColor', DIAL_COLOR_OPTIONS), [allProducts])
  const dynamicStrapColors = useMemo(() => getDynamicOptions('strapColor', STRAP_COLOR_OPTIONS), [allProducts])
  const dynamicCaseMaterials = useMemo(() => getDynamicOptions('caseMaterial', CASE_MATERIAL_OPTIONS), [allProducts])
  const dynamicWaterResistances = useMemo(() => getDynamicOptions('waterResistance', WATER_RESISTANCE_OPTIONS), [allProducts])
  const dynamicWarrantyPeriods = useMemo(() => getDynamicOptions('warrantyPeriod', WARRANTY_OPTIONS), [allProducts])
  const dynamicMovements = useMemo(() => getDynamicOptions('movement', MOVEMENT_OPTIONS), [allProducts])
  const dynamicGenders = useMemo(() => getDynamicOptions('gender', GENDER_OPTIONS), [allProducts])
  const dynamicCaseShapes = useMemo(() => getDynamicOptions('caseShape', CASE_SHAPE_OPTIONS), [allProducts])
  const dynamicStrapMaterials = useMemo(() => getDynamicOptions('strapMaterial', STRAP_MATERIAL_OPTIONS), [allProducts])

  const handleViewProduct = (product) => {
    setSelectedProduct(product)
    setModalMode('view')
    setShowModal(true)
  }

  const openInventoryProduct = async (productId) => {
    if (!productId) return
    const next = new URLSearchParams(searchParams)
    next.delete('view')
    next.delete('customer')
    next.delete('staff')
    next.delete('panel')
    next.delete('pivot')
    next.set('product', String(productId))
    setSearchParams(next)
  }

  useEffect(() => {
    const productId = searchParams.get('product')
    if (!productId || activeView !== 'inventory') return
    let cancelled = false
    getProduct(productId)
      .then((res) => {
        if (!cancelled && res?.data) handleViewProduct(res.data)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [searchParams, activeView])

  const changePageView = (view) => {
    const next = new URLSearchParams(searchParams)
    if (view === 'inventory') next.delete('view')
    else next.set('view', view)
    next.delete('customer')
    next.delete('staff')
    next.delete('panel')
    next.delete('pivot')
    next.delete('item')
    next.delete('record')
    next.delete('product')
    setSearchParams(next)
  }

  const openBoutiqueCustomer = (customerId) => {
    const next = new URLSearchParams(searchParams)
    next.set('view', isStoreAdmin(user) ? 'boutique' : 'customers')
    next.set('customer', customerId)
    next.delete('product')
    setSearchParams(next)
    setShowModal(false)
  }

  const boutiqueActivity = selectedProduct ? (
    <BoutiqueProductActivity product={selectedProduct} onOpenCustomer={openBoutiqueCustomer} />
  ) : null

  const handleEditProduct = (product) => {
    setSelectedProduct(product)
    setModalMode('edit')
    setShowModal(true)
  }

  const handleCreateProduct = () => {
    setSelectedProduct(null)
    setModalMode('create')
    setShowModal(true)
  }

  // Unified delete handler - opens confirmation modal
  const handleDeleteClick = (product) => {
    setDeleteProduct(product)
    setShowDeleteConfirm(true)
  }

  // Confirmed delete - calls API and updates UI
  const handleConfirmDelete = async () => {
    if (deleteProduct && deleteProduct._id) {
      try {
        await deleteProductMutation.mutateAsync(deleteProduct._id)
        // React Query automatically updates cache and refetches
        setShowDeleteConfirm(false)
        setDeleteProduct(null)
        // Also close action sheet if open
        setShowActionSheet(false)
        setActionSheetProduct(null)
      } catch (error) {
        console.error('Error deleting product:', error)
        alert('Failed to delete product')
      }
    }
  }

  const handleCancelDelete = () => {
    setShowDeleteConfirm(false)
    setDeleteProduct(null)
  }

  // Mobile-specific handlers
  const handleMoreClick = (product) => {
    setActionSheetProduct(product)
    setShowActionSheet(true)
  }

  const handleActionSheetDelete = () => {
    if (actionSheetProduct) {
      handleDeleteClick(actionSheetProduct)
    }
  }

  const handleActionSheetApprove = () => {
    if (actionSheetProduct) {
      setShowActionSheet(false)
      handleApprovePublish(actionSheetProduct)
    }
  }

  const handleActionSheetReportMismatch = () => {
    if (actionSheetProduct) {
      setShowActionSheet(false)
      handleOpenMismatchReport(actionSheetProduct)
    }
  }

  const handleActionSheetGetDetails = () => {
    if (actionSheetProduct) {
      setShowActionSheet(false)
      handleGetDetails(actionSheetProduct)
    }
  }

  const handleModalClose = () => {
    setShowModal(false)
    setSelectedProduct(null)
    if (searchParams.get('product')) {
      const next = new URLSearchParams(searchParams)
      next.delete('product')
      setSearchParams(next, { replace: true })
    }
  }

  const handleOpenExport = () => {
    setShowExportModal(true)
  }

  const handleConfirmExport = async (exportParams) => {
    try {
      await exportToCSV(exportParams)
      setShowExportModal(false)
    } catch (error) {
      console.error('Error exporting CSV:', error)
      alert('Failed to export CSV')
    }
  }

  const loading = productsLoading && products.length === 0

  // Mobile Layout
  if (isMobile) {
    return (
      <div className="mobile-dashboard">
        <BoutiqueBootstrap />
        <MobileHeader
          user={user}
          onLogout={logout}
          onCreateProduct={handleCreateProduct}
          onExportCSV={handleOpenExport}
          onImportCSV={() => setShowImportModal(true)}
          onMarkUsnSold={
            canEditProducts
              ? () => {
                  setMarkUsnProduct(null)
                  setShowMarkUsnSold(true)
                }
              : undefined
          }
        />
        <ImsPageTabs user={user} view={activeView} onChange={changePageView} />
        {activeView !== 'inventory' ? (
          <main className="mobile-dashboard-main">
            <BoutiqueWorkspace view={activeView} onOpenProduct={openInventoryProduct} />
          </main>
        ) : (
        <>

        {(user?.canViewStats !== false) && <MobileStatsBar stats={stats} />}

        {(user?.canAccessFilters !== false) && (
          <MobileSearchBar
            value={filters.search}
            onChange={(value) => handleFilterChange('search', value)}
            onFilterClick={() => setShowFilterSheet(true)}
            hasActiveFilters={hasActiveFilters}
          />
        )}

        <main className="mobile-dashboard-main">
          {loading && products.length === 0 ? (
            <div className="mobile-loading">Loading...</div>
          ) : (
            <>
              <BrandSummaryBar
                selectedBrand={filters.brand}
                brandStats={productsData?.brandStats}
                hasActiveFilters={hasActiveFilters}
                onClearFilters={handleClearFilters}
              />
              <MobileProductList
                products={products}
                onView={handleViewProduct}
                onEdit={handleEditProduct}
                onMoreClick={handleMoreClick}
                loading={productsLoading}
                selectedIds={selectedIds}
                onSelectionChange={setSelectedIds}
                page={pagination.page}
                limit={pagination.limit}
              />
              {pagination.pages > 0 &&
                !showFilterSheet &&
                !showModal &&
                !showActionSheet &&
                !showDeleteConfirm && (
                  <div style={{ paddingBottom: selectedIds.size > 0 ? '100px' : '0' }}>
                    <MobilePagination
                      page={pagination.page}
                      totalPages={pagination.pages}
                      onPageChange={handlePageChange}
                    />
                  </div>
                )}
            </>
          )}
        </main>

        {selectedIds.size > 0 ? (
          <MobileSelectionBar
            selectedCount={selectedIds.size}
            selectedIds={selectedIds}
            products={products}
            onBulkEdit={async (updates) => {
              try {
                await saveWithBrandSkuGuard(
                  (data) =>
                    saveWithInventoryGuard(
                      (inner) =>
                        patchProductsBulkMutation.mutateAsync({
                          ids: Array.from(selectedIds),
                          data: inner,
                        }),
                      data
                    ),
                  updates
                )
                setSelectedIds(new Set())
              } catch (error) {
                if (error?.cancelled) return
                console.error('Bulk update error:', error)
                alert(error.response?.data?.message || 'Some products failed to update')
              }
            }}
            onBulkDelete={async () => {
              if (!window.confirm(`Are you sure you want to delete ${selectedIds.size} product(s)?`)) {
                return
              }
              try {
                await deleteProductsBulkMutation.mutateAsync({
                  ids: Array.from(selectedIds)
                })
                setSelectedIds(new Set())
              } catch (error) {
                console.error('Bulk delete error:', error)
                alert('Some products failed to delete')
              }
            }}
            onBulkCategoryChange={async (category) => {
              try {
                await patchProductsBulkMutation.mutateAsync({
                  ids: Array.from(selectedIds),
                  data: { category }
                })
                setSelectedIds(new Set())
              } catch (error) {
                console.error('Bulk category change error:', error)
                alert(error.response?.data?.message || 'Some products failed to update')
              }
            }}
            onBulkExportCSV={handleOpenExport}
            onBulkGetDetails={canEditProducts ? handleBulkGetDetails : undefined}
            onBulkApprove={canPublish ? handleBulkApprove : undefined}
            bulkBusy={Boolean(enrichmentBusy)}
            bulkProgress={bulkProgress}
            onClearSelection={() => setSelectedIds(new Set())}
          />
        ) : (
          canEditProducts ? (
            <MobileFAB
              onCreateProduct={handleCreateProduct}
              onExportCSV={handleOpenExport}
              onImportCSV={() => setShowImportModal(true)}
            />
          ) : (
            <button
              onClick={handleOpenExport}
              style={{
                position: 'fixed',
                bottom: '24px',
                right: '24px',
                width: '56px',
                height: '56px',
                borderRadius: '50%',
                backgroundColor: '#0f172a',
                color: 'white',
                border: 'none',
                boxShadow: '0 4px 10px rgba(0, 0, 0, 0.3)',
                zIndex: 40,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer'
              }}
              title="Export CSV"
            >
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            </button>
          )
        )}
        </>
        )}

        <MobileFilterSheet
          isOpen={showFilterSheet}
          onClose={() => setShowFilterSheet(false)}
          brands={brands}
          filters={filters}
          onFilterChange={handleFilterChange}
          onClearFilters={handleClearFilters}
        />

        <MobileActionSheet
          isOpen={showActionSheet}
          onClose={() => {
            setShowActionSheet(false)
            setActionSheetProduct(null)
          }}
          product={actionSheetProduct}
          canPublish={canPublish}
          canEdit={canEditProducts}
          onApprove={handleActionSheetApprove}
          onReportMismatch={
            canEditProducts ? handleActionSheetReportMismatch : undefined
          }
          onGetDetails={
            actionSheetProduct && isEnrichableProduct(actionSheetProduct)
              ? handleActionSheetGetDetails
              : undefined
          }
          onDelete={handleActionSheetDelete}
        />

        <MismatchReportModal
          isOpen={!!mismatchProduct}
          onClose={() => !mismatchSubmitting && setMismatchProduct(null)}
          onSubmit={handleSubmitMismatchReport}
          product={mismatchProduct}
          submitting={mismatchSubmitting}
        />

        <MarkUsnSoldModal
          isOpen={showMarkUsnSold}
          product={markUsnProduct}
          onClose={() => {
            setShowMarkUsnSold(false)
            setMarkUsnProduct(null)
          }}
          onSold={(updatedProduct) => {
            queryClient.invalidateQueries({ queryKey: productKeys.all })
            if (updatedProduct?._id) {
              setSelectedProduct((prev) =>
                prev && String(prev._id) === String(updatedProduct._id)
                  ? { ...prev, availableUsns: updatedProduct.availableUsns, ...(updatedProduct.inventory != null ? { inventory: updatedProduct.inventory } : {}) }
                  : prev
              )
              setMarkUsnProduct((prev) =>
                prev && String(prev._id) === String(updatedProduct._id)
                  ? { ...prev, availableUsns: updatedProduct.availableUsns, ...(updatedProduct.inventory != null ? { inventory: updatedProduct.inventory } : {}) }
                  : prev
              )
            }
          }}
        />

        <DeleteConfirmModal
          isOpen={showDeleteConfirm}
          onClose={handleCancelDelete}
          onConfirm={handleConfirmDelete}
          product={deleteProduct}
        />

        {showModal && (
          <MobileProductModal
            product={selectedProduct}
            mode={modalMode}
            onClose={handleModalClose}
            onSave={handleModalClose}
            brands={brands}
            isOwner={isOwner}
            dynamicDialColors={dynamicDialColors}
            dynamicStrapColors={dynamicStrapColors}
            dynamicCategories={dynamicCategories}
            dynamicCaseMaterials={dynamicCaseMaterials}
            dynamicWaterResistances={dynamicWaterResistances}
            dynamicWarrantyPeriods={dynamicWarrantyPeriods}
            dynamicMovements={dynamicMovements}
            dynamicGenders={dynamicGenders}
            dynamicCaseShapes={dynamicCaseShapes}
            dynamicStrapMaterials={dynamicStrapMaterials}
            canEditSeo={canEditSeo}
            onMarkUsnSold={
              canEditProducts &&
              selectedProduct &&
              isUsnBrand(selectedProduct.brand)
                ? () => {
                    setMarkUsnProduct(selectedProduct)
                    setShowMarkUsnSold(true)
                  }
                : undefined
            }
            boutiqueActivity={boutiqueActivity}
          />
        )}

        <ExportModal
          isOpen={showExportModal}
          onClose={() => setShowExportModal(false)}
          onConfirm={handleConfirmExport}
          brands={brands}
          currentFilters={{
            brand: filters.brand || undefined,
            search: debouncedSearch || undefined
          }}
          selectedCount={selectedIds.size}
          selectedIds={selectedIds}
          pagination={pagination}
        />

        <ImportModal
          isOpen={showImportModal}
          onClose={() => setShowImportModal(false)}
          onUploadSuccess={() => {
            window.location.reload()
          }}
        />
      </div>
    )
  }

  // Desktop Layout (unchanged)
  return (
    <div className="dashboard">
      <BoutiqueBootstrap />
      <header className="dashboard-header">
        <div className="header-content">
          <div className="dashboard-brand">
            <img
              src="https://i.ibb.co/2XHCWRL/samay-logo.png"
              alt="Samay IMS logo"
              className="dashboard-logo"
            />
          </div>
          <ImsHeaderActions
            showMarkUsnSold={!!canEditProducts}
            onMarkUsnSold={() => {
              setMarkUsnProduct(null)
              setShowMarkUsnSold(true)
            }}
          />
        </div>
      </header>
      <ImsPageTabs user={user} view={activeView} onChange={changePageView} />
      {activeView !== 'inventory' ? (
        <BoutiqueWorkspace view={activeView} onOpenProduct={openInventoryProduct} />
      ) : (
      <main className="dashboard-main">
        {loading && !stats && products.length === 0 ? (
          <div className="loading">Loading...</div>
        ) : (
          <>
            {user?.canViewStats !== false && <StatsCards stats={stats} />}

            <div className="dashboard-controls">
              {user?.canAccessFilters !== false && (
                <div className="controls-left">
                  <input
                    type="text"
                    placeholder="Search products..."
                    value={filters.search}
                    onChange={(e) => handleFilterChange('search', e.target.value)}
                    className="search-input"
                  />
                  <select
                    value={filters.brand}
                    onChange={(e) => handleFilterChange('brand', e.target.value)}
                    className="brand-filter"
                  >
                    <option value="">All Brands</option>
                    {brands.map((brand) => (
                      <option key={brand} value={brand}>
                        {getDisplayBrand(brand)}
                      </option>
                    ))}
                  </select>

                  <select
                    value={`${filters.sortBy}-${filters.sortOrder}`}
                    onChange={(e) => {
                      const [sortBy, sortOrder] = e.target.value.split('-');
                      setFilters(prev => ({ ...prev, sortBy, sortOrder, page: 1 }));
                    }}
                    className="brand-filter"
                    style={{ minWidth: '180px' }}
                  >
                    <option value="createdAt-desc">Newest Added First</option>
                    <option value="createdAt-asc">Oldest Added First</option>
                    <option value="title-asc">Title: A to Z</option>
                    <option value="title-desc">Title: Z to A</option>
                    <option value="price-asc">Price: Low to High</option>
                    <option value="price-desc">Price: High to Low</option>
                    <option value="inventory-asc">Inventory: Low to High</option>
                    <option value="inventory-desc">Inventory: High to Low</option>
                  </select>
                  <button
                    onClick={handleClearFilters}
                    disabled={!hasActiveFilters}
                    style={{
                      padding: '0.75rem 1.25rem',
                      background: hasActiveFilters ? '#dc3545' : '#e2e8f0',
                      color: hasActiveFilters ? '#ffffff' : '#94a3b8',
                      border: 'none',
                      borderRadius: '4px',
                      cursor: hasActiveFilters ? 'pointer' : 'not-allowed',
                      fontSize: '0.95rem',
                      fontWeight: '700',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      transition: 'all 0.2s',
                    }}
                    type="button"
                    onMouseEnter={(e) => {
                      if (hasActiveFilters) e.target.style.backgroundColor = '#c82333';
                    }}
                    onMouseLeave={(e) => {
                      if (hasActiveFilters) {
                        e.target.style.backgroundColor = '#dc3545';
                      } else {
                        e.target.style.backgroundColor = '#e2e8f0';
                      }
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18"></line>
                      <line x1="6" y1="6" x2="18" y2="18"></line>
                    </svg>
                    Clear All
                  </button>
                </div>
              )}
              <div className="controls-right" style={user?.canAccessFilters === false ? { marginLeft: 'auto' } : {}}>
                {canEditProducts && (
                  <>
                    <button onClick={handleCreateProduct} className="btn-primary">
                      + Add Product
                    </button>
                    <button onClick={() => setShowImportModal(true)} className="btn-secondary" style={{ marginRight: '8px' }}>
                      Import CSV
                    </button>
                  </>
                )}
                <button onClick={handleOpenExport} className="btn-secondary">
                  Export CSV
                </button>
              </div>
            </div>

            {user?.canAccessFilters !== false && (
              /* Date Range Sub-row */
              <div className="date-range-filters-bar" style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '1.5rem', flexWrap: 'wrap', background: '#f8fafc', padding: '10px 16px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                    <line x1="16" y1="2" x2="16" y2="6" />
                    <line x1="8" y1="2" x2="8" y2="6" />
                    <line x1="3" y1="10" x2="21" y2="10" />
                  </svg>
                  <span style={{ fontSize: '13px', color: '#475569', fontWeight: '600' }}>Added Date Range:</span>
                  <input
                    type="date"
                    value={filters.startDate}
                    onChange={(e) => handleFilterChange('startDate', e.target.value)}
                    style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px', fontSize: '13px', color: '#0a1638', outline: 'none', backgroundColor: '#ffffff' }}
                  />
                  <span style={{ fontSize: '13px', color: '#64748b' }}>to</span>
                  <input
                    type="date"
                    value={filters.endDate}
                    onChange={(e) => handleFilterChange('endDate', e.target.value)}
                    style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px', fontSize: '13px', color: '#0a1638', outline: 'none', backgroundColor: '#ffffff' }}
                  />
                  <button
                    type="button"
                    disabled={!hasDateRange}
                    onMouseDown={(e) => {
                      // Blur date inputs first so the native picker cannot steal/cancel the click
                      if (e.button !== 0 || !hasDateRange) return
                      e.preventDefault()
                      handleClearDateRange()
                    }}
                    onClick={(e) => {
                      e.preventDefault()
                      if (!hasDateRange) return
                      handleClearDateRange()
                    }}
                    style={{
                      padding: '6px 12px',
                      fontSize: '12px',
                      fontWeight: '700',
                      background: hasDateRange ? '#475569' : '#e2e8f0',
                      border: 'none',
                      borderRadius: '4px',
                      cursor: hasDateRange ? 'pointer' : 'not-allowed',
                      color: hasDateRange ? '#ffffff' : '#94a3b8',
                      transition: 'all 0.2s',
                    }}
                    onMouseEnter={(e) => {
                      if (hasDateRange) e.currentTarget.style.backgroundColor = '#334155'
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.backgroundColor = hasDateRange ? '#475569' : '#e2e8f0'
                    }}
                  >
                    Clear Range
                  </button>
                </div>
              </div>
            )}

            <BrandSummaryBar
              selectedBrand={filters.brand}
              brandStats={productsData?.brandStats}
              hasActiveFilters={hasActiveFilters}
            />

            {/* Above the table so selection is obvious; was below 50 rows + stuck under sticky header */}
            {selectedIds.size > 0 && (
              <BulkActions
                selectedCount={selectedIds.size}
                selectedIds={selectedIds}
                products={products}
                onBulkEdit={async (updates) => {
                  try {
                    await saveWithBrandSkuGuard(
                      (data) =>
                        saveWithInventoryGuard(
                          (inner) =>
                            patchProductsBulkMutation.mutateAsync({
                              ids: Array.from(selectedIds),
                              data: inner,
                            }),
                          data
                        ),
                      updates
                    )
                    setSelectedIds(new Set())
                  } catch (error) {
                    if (error?.cancelled) return
                    console.error('Bulk update error:', error)
                    alert(error.response?.data?.message || 'Some products failed to update')
                  }
                }}
                onBulkDelete={async () => {
                  if (!window.confirm(`Are you sure you want to delete ${selectedIds.size} product(s)?`)) {
                    return
                  }
                  try {
                    await deleteProductsBulkMutation.mutateAsync({
                      ids: Array.from(selectedIds)
                    })
                    setSelectedIds(new Set())
                  } catch (error) {
                    console.error('Bulk delete error:', error)
                    alert('Some products failed to delete')
                  }
                }}
                onBulkCategoryChange={async (category) => {
                  try {
                    await patchProductsBulkMutation.mutateAsync({
                      ids: Array.from(selectedIds),
                      data: { category }
                    })
                    setSelectedIds(new Set())
                  } catch (error) {
                    console.error('Bulk category change error:', error)
                    alert(error.response?.data?.message || 'Some products failed to update')
                  }
                }}
                onBulkExportCSV={handleOpenExport}
                onBulkGetDetails={canEditProducts ? handleBulkGetDetails : undefined}
                onBulkApprove={canPublish ? handleBulkApprove : undefined}
                bulkBusy={Boolean(enrichmentBusy)}
                bulkProgress={bulkProgress}
                onClearSelection={() => setSelectedIds(new Set())}
              />
            )}

            <InventoryTable
              products={products}
              onView={handleViewProduct}
              onEdit={handleEditProduct}
              onDelete={handleDeleteClick}
              onGetDetails={canEditProducts ? handleGetDetails : undefined}
              onApprove={canPublish ? handleApprovePublish : undefined}
              onReportMismatch={
                canEditProducts ? handleOpenMismatchReport : undefined
              }
              enrichmentBusy={enrichmentBusy}
              loading={productsLoading}
              selectedIds={selectedIds}
              onSelectionChange={setSelectedIds}
              page={pagination.page}
              limit={pagination.limit}
              canEdit={canEditProducts}
              canPublish={canPublish}
            />

            {pagination.pages > 0 && (
              <PaginationBar
                page={pagination.page}
                pages={pagination.pages}
                total={pagination.total}
                limit={pagination.limit}
                onPageChange={handlePageChange}
              />
            )}
          </>
        )}
      </main>
      )}

      {showModal && (
        <ProductModal
          product={selectedProduct}
          mode={modalMode}
          onClose={handleModalClose}
          onSave={handleModalClose}
          brands={brands}
          isOwner={isOwner}
          dynamicDialColors={dynamicDialColors}
          dynamicStrapColors={dynamicStrapColors}
          dynamicCategories={dynamicCategories}
          dynamicCaseMaterials={dynamicCaseMaterials}
          dynamicWaterResistances={dynamicWaterResistances}
          dynamicWarrantyPeriods={dynamicWarrantyPeriods}
          dynamicMovements={dynamicMovements}
          dynamicGenders={dynamicGenders}
          dynamicCaseShapes={dynamicCaseShapes}
          dynamicStrapMaterials={dynamicStrapMaterials}
          canEditSeo={canEditSeo}
          onGetDetails={
            selectedProduct &&
            isEnrichableProduct(selectedProduct) &&
            canEditProducts
              ? () => handleGetDetails(selectedProduct)
              : undefined
          }
          enrichmentBusy={enrichmentBusy}
          onMarkUsnSold={
            canEditProducts &&
            selectedProduct &&
            isUsnBrand(selectedProduct.brand)
              ? () => {
                  setMarkUsnProduct(selectedProduct)
                  setShowMarkUsnSold(true)
                }
              : undefined
          }
          boutiqueActivity={boutiqueActivity}
        />
      )}

      <MismatchReportModal
        isOpen={!!mismatchProduct}
        onClose={() => !mismatchSubmitting && setMismatchProduct(null)}
        onSubmit={handleSubmitMismatchReport}
        product={mismatchProduct}
        submitting={mismatchSubmitting}
      />

      <MarkUsnSoldModal
        isOpen={showMarkUsnSold}
        product={markUsnProduct}
        onClose={() => {
          setShowMarkUsnSold(false)
          setMarkUsnProduct(null)
        }}
        onSold={(updatedProduct) => {
          queryClient.invalidateQueries({ queryKey: productKeys.all })
          if (updatedProduct?._id) {
            setSelectedProduct((prev) =>
              prev && String(prev._id) === String(updatedProduct._id)
                ? { ...prev, availableUsns: updatedProduct.availableUsns, ...(updatedProduct.inventory != null ? { inventory: updatedProduct.inventory } : {}) }
                : prev
            )
            setMarkUsnProduct((prev) =>
              prev && String(prev._id) === String(updatedProduct._id)
                ? { ...prev, availableUsns: updatedProduct.availableUsns, ...(updatedProduct.inventory != null ? { inventory: updatedProduct.inventory } : {}) }
                : prev
            )
          }
        }}
      />

      <DeleteConfirmModal
        isOpen={showDeleteConfirm}
        onClose={handleCancelDelete}
        onConfirm={handleConfirmDelete}
        product={deleteProduct}
      />

      <ExportModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        onConfirm={handleConfirmExport}
        brands={brands}
        currentFilters={{
          brand: filters.brand || undefined,
          search: debouncedSearch || undefined
        }}
        selectedCount={selectedIds.size}
        selectedIds={selectedIds}
        pagination={pagination}
      />

      <ImportModal
        isOpen={showImportModal}
        onClose={() => setShowImportModal(false)}
        onUploadSuccess={() => {
          window.location.reload()
        }}
      />
    </div>
  )
}

export default Dashboard
