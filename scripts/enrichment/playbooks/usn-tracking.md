# USN tracking (Longines / Rado / Tissot)

Optional unique serial numbers per physical piece.

## Switch

- Code: `backend/utils/usn.js` → `USN_MANDATORY`
- Today: `false` (past stock may lack USNs)
- Later: set `true` once every in-stock piece for these brands has a USN

## Data

- `Product.availableUsns` — unsold USNs still in stock (**strings only**; UI stays simple)
- `UsnAcquisition` collection — `{ product, usn, acquiredAt, source, invoiceNo }`  
  - Survives sold → rebuy (history not wiped when a USN leaves `availableUsns`)  
  - `source`: `stock_excel` | `purchase_invoice` | `manual` | …  
  - Unique on `product + usn + source` (idempotent imports)
- `Order.items[].soldUsns` — USNs attached at fulfillment
- `UsnSale` collection — sold history (`soldAt`, optional `acquiredAt` copied at sale time; voided on cancel)

### Date conventions (stock / invoice backfill)

- Excel stock sheets → `acquiredAt` **2026-11-30** (`stock_excel`)
- Purchase invoice PDFs → bill date on the invoice (`purchase_invoice`; wins over excel for the same USN)

Backfill: `node scripts/enrichment/backfill-usn-acquired-dates.js`

## UI

- IMS product create/edit (desktop + mobile): multi-USN inputs for those three brands only
- My Store → Orders fulfillment: pick USN(s) per line when the product still has available USNs

## Notes

- Do not invent Busy inventory sync for USNs; Busy sales import stays analytics-only
- Inventory count is not hard-locked to `availableUsns.length` while optional

## Purchase invoices (dev intake)

Gmail purchase-invoice parsing lives under `dev/gmail-purchase-invoices/` (Cursor MCP: `gmail-purchase-invoices-dev`). It can propose `availableUsnsToAdd` + stock qty from invoice text, but **must not** auto-apply to Mongo until promoted from dry-run. See that folder’s README.
