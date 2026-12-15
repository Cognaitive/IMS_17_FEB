import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AuthContext } from '../context/AuthContext'
import { isStoreAdmin } from '../utils/roles'
import ViewAsPicker from './ViewAsPicker'
import { fitVisibleCount } from './headerOverflow'

const ImsHeaderActions = ({ showMarkUsnSold, onMarkUsnSold }) => {
  const navigate = useNavigate()
  const { user, realUser, logout, canAccessMyStore, isViewAs } = useContext(AuthContext)
  const containerRef = useRef(null)
  const measureRef = useRef(null)
  const moreBtnRef = useRef(null)
  const menuRef = useRef(null)
  const itemRefs = useRef([])
  const [visibleCount, setVisibleCount] = useState(20)
  const [menuOpen, setMenuOpen] = useState(false)

  const showMismatch = !isViewAs && isStoreAdmin(realUser)
  const showStaff =
    !isViewAs && String(realUser?.role || '').toLowerCase() === 'owner'

  const collapsible = []
  if (showMarkUsnSold) {
    collapsible.push({
      key: 'mark-usn',
      label: 'Mark USN sold',
      title: 'Mark Longines / Rado / Tissot serial sold',
      onClick: onMarkUsnSold,
    })
  }
  collapsible.push(
    { key: 'new-listings', label: 'New listings', onClick: () => navigate('/new-listings') },
    {
      key: 'enrichment',
      label: 'Enrichment status',
      onClick: () => navigate('/enrichment-status'),
    },
    {
      key: 'activity',
      label: 'Activity History',
      onClick: () => navigate('/activity-history'),
    },
    {
      key: 'listing-audit',
      label: 'Listing Audit',
      onClick: () => navigate('/listing-audit'),
    }
  )
  if (showMismatch) {
    collapsible.push({
      key: 'mismatch',
      label: 'Mismatch queue',
      onClick: () => navigate('/mismatch-queue'),
    })
  }
  if (showStaff) {
    collapsible.push({
      key: 'staff',
      label: 'Staff Management',
      className: 'btn-staff-management',
      style: {
        background: '#4f46e5',
        color: 'white',
        border: 'none',
        padding: '0.4rem 1rem',
        borderRadius: '6px',
        cursor: 'pointer',
        marginRight: '8px',
        fontWeight: 'bold',
      },
      onClick: () => navigate('/my-store/staffs'),
    })
  }

  const collapsibleKey = collapsible.map((item) => item.key).join('|')
  const hidden = collapsible.slice(visibleCount)
  const shown = collapsible.slice(0, visibleCount)

  useLayoutEffect(() => {
    const container = containerRef.current
    const measure = measureRef.current
    if (!container || !measure) return

    const measureNow = () => {
      const overflowEls = measure.querySelectorAll('[data-overflow-item]')
      const moreEl = measure.querySelector('[data-more]')
      if (!moreEl || moreEl.offsetWidth === 0) return
      const outerWidth = (el) => {
        const cs = getComputedStyle(el)
        return (
          el.offsetWidth +
          (parseFloat(cs.marginLeft) || 0) +
          (parseFloat(cs.marginRight) || 0)
        )
      }
      const overflowWidths = []
      for (const el of overflowEls) {
        if (el.offsetWidth === 0) return
        overflowWidths.push(outerWidth(el))
      }
      const pinnedOuterWidths = []
      for (const el of container.querySelectorAll('[data-pinned]')) {
        if (el.offsetWidth === 0) continue
        const cs = getComputedStyle(el)
        pinnedOuterWidths.push(
          el.offsetWidth +
            (parseFloat(cs.marginLeft) || 0) +
            (parseFloat(cs.marginRight) || 0)
        )
      }
      const gap = parseFloat(getComputedStyle(container).columnGap) || 0
      const next = fitVisibleCount({
        available: container.clientWidth,
        overflowWidths,
        moreWidth: outerWidth(moreEl),
        pinnedOuterWidths,
        gap,
      })
      setVisibleCount((prev) => (prev === next ? prev : next))
    }

    measureNow()
    const ro = new ResizeObserver(measureNow)
    const mo = new MutationObserver(measureNow)
    ro.observe(container)
    container.querySelectorAll('[data-pinned]').forEach((el) => {
      ro.observe(el)
      mo.observe(el, { childList: true, subtree: true, characterData: true })
    })
    let cancelled = false
    document.fonts?.ready?.then(() => {
      if (!cancelled) measureNow()
    })
    return () => {
      cancelled = true
      ro.disconnect()
      mo.disconnect()
    }
  }, [collapsibleKey, canAccessMyStore, showStaff, user?.name])

  useEffect(() => {
    if (hidden.length === 0 && menuOpen) setMenuOpen(false)
  }, [hidden.length, menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const frame = requestAnimationFrame(() => {
      itemRefs.current[0]?.focus()
    })
    const onPointer = (event) => {
      const more = moreBtnRef.current
      const menu = menuRef.current
      if (more?.contains(event.target) || menu?.contains(event.target)) return
      setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('mousedown', onPointer)
    }
  }, [menuOpen])

  const closeMenu = () => {
    setMenuOpen(false)
    moreBtnRef.current?.focus()
  }

  const runItem = (item) => {
    setMenuOpen(false)
    item.onClick?.()
  }

  const onMoreKeyDown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!menuOpen) setMenuOpen(true)
      else if (event.key === 'ArrowDown') itemRefs.current[0]?.focus()
      else itemRefs.current[hidden.length - 1]?.focus()
    } else if (event.key === 'Escape' && menuOpen) {
      event.preventDefault()
      closeMenu()
    }
  }

  const onMenuKeyDown = (event) => {
    const items = itemRefs.current.filter(Boolean)
    const index = items.indexOf(document.activeElement)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      items[(index + 1) % items.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      items[(index - 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      items[items.length - 1]?.focus()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeMenu()
    } else if (event.key === 'Tab') {
      setMenuOpen(false)
    }
  }

  return (
    <div className="header-actions" ref={containerRef}>
      <div className="header-nav-measure" ref={measureRef} aria-hidden="true">
        {collapsible.map((item) => (
          <button
            key={item.key}
            type="button"
            className={item.className || 'btn-activity-history'}
            style={item.style}
            data-overflow-item=""
            tabIndex={-1}
          >
            {item.label}
          </button>
        ))}
        <button
          type="button"
          className="btn-activity-history"
          data-more=""
          tabIndex={-1}
        >
          More
        </button>
      </div>

      {shown.map((item) => (
        <button
          key={item.key}
          type="button"
          className={item.className || 'btn-activity-history'}
          style={item.style}
          title={item.title}
          onClick={item.onClick}
        >
          {item.label}
        </button>
      ))}

      {hidden.length > 0 && (
        <div
          className="header-more"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setMenuOpen(false)
            }
          }}
        >
          <button
            ref={moreBtnRef}
            type="button"
            className="btn-activity-history header-more-button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="ims-header-more-menu"
            onClick={() => setMenuOpen((open) => !open)}
            onKeyDown={onMoreKeyDown}
          >
            More
          </button>
          {menuOpen && (
            <div
              ref={menuRef}
              id="ims-header-more-menu"
              className="header-more-menu"
              role="menu"
              aria-label="More"
              onKeyDown={onMenuKeyDown}
            >
              {hidden.map((item, index) => (
                <button
                  key={item.key}
                  type="button"
                  role="menuitem"
                  className="header-more-item"
                  tabIndex={-1}
                  title={item.title}
                  ref={(el) => {
                    itemRefs.current[index] = el
                  }}
                  onClick={() => runItem(item)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {canAccessMyStore && (
        <button
          type="button"
          data-pinned=""
          className="btn-my-store"
          style={{
            background: '#0a1638',
            color: 'white',
            border: 'none',
            padding: '0.4rem 1rem',
            borderRadius: '6px',
            cursor: 'pointer',
            marginRight: '8px',
            fontWeight: 'bold',
          }}
          onClick={() => navigate('/my-store/orders')}
        >
          My Store
        </button>
      )}
      <div data-pinned="" className="header-pinned-slot">
        <ViewAsPicker />
      </div>
      <span data-pinned="" className="user-info">
        Welcome, {user?.name}
      </span>
      <button
        type="button"
        data-pinned=""
        onClick={logout}
        className="logout-button"
      >
        Logout
      </button>
    </div>
  )
}

export default ImsHeaderActions
