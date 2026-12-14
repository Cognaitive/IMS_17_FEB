# Citizen enrichment

- **Primary:** Official `citizenwatches.store` Angular SPA → `/api/v1/products/{series}/{slug}/` (Node OK; media on CloudFront)
- **Retailers (after official miss):** Just In Time → Helios
- **SKU form:** `NJ0232-53X` (hyphens OK; compact IMS `NJ023253X`). Helios PDP slug drops hyphens (`nj023253x`)
- **Images:** never copy certificate / warranty-card / `WarrantyImage-*` / last-gallery cert slides (`retailerImageHygiene` on extract + merge + apply)
- **Get details:** `POST /api/products/:id/enrich` (brand `Citizen`) — needs backend + IMS UI deploy
- **Proof SKU:** `NJ0232-53X`
  - Official: https://www.citizenwatches.store/products/mechanical/nj0232-53x
  - JIT: https://justintime.in/products/citizen-tsuyosa-men-automatic-green-dial-analog-stainless-steel-watch-nj0232-53x
  - Helios: https://www.helioswatchstore.com/citizen-men-tsuyosa-shore-round-green-watches-nj023253x.html

```bash
node run-citizen.js NJ0232-53X
node run-citizen.js NJ0232-53X --official-only --download-images --out output/citizen-batch
node run-citizen.js --csv input/citizen-skus.csv --download-images --out output/citizen-batch
```
