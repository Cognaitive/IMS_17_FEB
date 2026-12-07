# Guess enrichment

- **Primary:** Official `guesswatches.com` Shopify JSON
- **Retailers (after official miss):** Just In Time → Tata Cliq Luxury → Collective → TGT Luxe → Ethos
- **SKU form:** `GW1061G2`, `W…` Guess watch refs (compact IMS)
- **Images:** never copy certificate / warranty-card / last-gallery cert slides (`retailerImageHygiene` on extract + merge + apply)
- **Get details:** `POST /api/products/:id/enrich` (brand `Guess`) — needs backend + IMS UI deploy
- **Proof SKU:** `GW1061G2`
  - Official: https://guesswatches.com/products/guess-mens-gold-tone-analog-watch-gw1061g2
  - JIT: https://justintime.in/products/guess-men-quartz-blue-dial-multi-function-stainless-steel-watch-gw1061g2
  - Tata: https://luxury.tatacliq.com/guess-velocity-men-43-mm/p-mp000000030856714

```bash
node run-guess.js GW1061G2
node run-guess.js GW1061G2 --official-only --download-images --out output/guess-batch
node run-guess.js --csv input/guess-skus.csv --download-images --out output/guess-batch
```
