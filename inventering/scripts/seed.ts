// Fetches the live catalogue and writes the copy that ships with the app, so it is complete before the first sync.
// Run: node scripts/seed.ts
import { writeFileSync } from 'node:fs'
import { fetchCatalog } from '../src/lib/shop.ts'

const c = await fetchCatalog((d, t) => process.stdout.write(`\r${d}/${t} `))
writeFileSync(new URL('../public/catalog-seed.json', import.meta.url), JSON.stringify({ at: Date.now(), shopTotal: c.shopTotal, cats: c.cats, rows: c.rows }))
console.log(`\n${c.shopTotal} produkter, ${c.rows.length} rader, utan läsbara varianter: ${c.orphans.join(', ') || 'inga'}`)
