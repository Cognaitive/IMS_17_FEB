# USN tracking (Longines / Rado / Tissot)

Optional unique serial numbers per physical piece.

## Switch

- Code: `backend/utils/usn.js` → `USN_MANDATORY`
- Today: `false` (past stock may lack USNs)
- Later: set `true` once every in-stock piece for these brands has a USN

## Data

- `Product.availableUsns` — unsold USNs still in stock
- `Order.items[].soldUsns` — USNs attached at fulfillment
- `UsnSale` collection — queryable sold history (product, usn, order, staff, timestamp; voided on cancel)

## UI

- IMS product create/edit (desktop + mobile): multi-USN inputs for those three brands only
- My Store → Orders fulfillment: pick USN(s) per line when the product still has available USNs

## Notes

- Do not invent Busy inventory sync for USNs; Busy sales import stays analytics-only
- Inventory count is not hard-locked to `availableUsns.length` while optional
