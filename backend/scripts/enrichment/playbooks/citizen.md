# Citizen enrichment

- **Primary:** Official `citizenwatches.store` Angular SPA → `/api/v1/products/{series}/{slug}/` (Node OK; media on CloudFront)
- **Retailers (after official miss):** Just In Time → Myntra → Helios
- **SKU form:** `NJ0232-53X` / `AO3009-04E` (hyphens OK; compact IMS `NJ023253X` / `AO300904E`). Discovery tries hyphen + no-hyphen search/suggest variants. Helios PDP slug drops hyphens (`nj023253x`)
- **Images:** never copy certificate / warranty-card / `WarrantyImage-*` / last-gallery cert slides (`retailerImageHygiene` on extract + merge + apply)
- **Get details / mismatch:** `POST /api/products/:id/enrich` + mismatch-report (Myntra allowed)
- **Proof SKU:** `NJ0232-53X`
  - Official: https://www.citizenwatches.store/products/mechanical/nj0232-53x
  - JIT: https://justintime.in/products/citizen-tsuyosa-men-automatic-green-dial-analog-stainless-steel-watch-nj0232-53x
  - Helios: https://www.helioswatchstore.com/citizen-men-tsuyosa-shore-round-green-watches-nj023253x.html
- **AO3009-04E** (not on official store):
  - JIT: https://justintime.in/products/citizen-men-quartz-black-dial-analog-leather-watch-ao3009-04e
  - Myntra: https://www.myntra.com/watches/citizen/citizen-men-black-dual-dial-watch-ao3009-04e/1071198/buy
  - Tata: https://luxury.tatacliq.com/citizen-ao3009-04e-watch-for-men/p-mp000000009552505

```bash
node run-citizen.js NJ0232-53X
node run-citizen.js AO300904E
node run-citizen.js AO3009-04E --myntra-url 'https://www.myntra.com/watches/citizen/citizen-men-black-dual-dial-watch-ao3009-04e/1071198/buy'
node run-citizen.js NJ0232-53X --official-only --download-images --out output/citizen-batch
node run-citizen.js --csv input/citizen-skus.csv --download-images --out output/citizen-batch
```
