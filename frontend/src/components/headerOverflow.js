/**
 * How many leading overflow actions fit beside pinned actions.
 * When not all fit, reserve space for a More button. Returns the count to show.
 */
export function fitVisibleCount({
  available,
  overflowWidths,
  moreWidth,
  pinnedOuterWidths,
  gap,
}) {
  const widths = Array.isArray(overflowWidths) ? overflowWidths : []
  const pinned = Array.isArray(pinnedOuterWidths) ? pinnedOuterWidths : []
  const pinnedWidth = pinned.reduce((sum, w) => sum + w, 0)
  const gapPx = Number.isFinite(gap) ? gap : 0
  const more = Number.isFinite(moreWidth) ? moreWidth : 0
  const room = Number.isFinite(available) ? available : 0

  for (let n = widths.length; n >= 0; n--) {
    let overflowSum = 0
    for (let i = 0; i < n; i++) overflowSum += widths[i]
    const needMore = n < widths.length
    const count = n + (needMore ? 1 : 0) + pinned.length
    const gaps = Math.max(0, count - 1) * gapPx
    const total = overflowSum + (needMore ? more : 0) + pinnedWidth + gaps
    if (total <= room + 1) return n
  }
  return 0
}
