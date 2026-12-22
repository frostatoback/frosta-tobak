import { useEffect, useState } from 'preact/hooks'
import { fetchCatalog, fetchExtras } from '../lib/shop.ts'
import { store } from '../lib/store.ts'
import type { CatRow } from '../lib/types.ts'
import { fmtInt, pl } from '../lib/num.ts'
import { confirmText, toast } from './kit.tsx'

const state = { busy: false, done: 0, total: 40, text: '', error: '' }
const subs = new Set<() => void>()
const set = (v: Partial<typeof state>) => { Object.assign(state, v); subs.forEach((f) => f()) }
export function syncState() {
  const [, tick] = useState(0)
  useEffect(() => { const f = () => tick((n) => n + 1); subs.add(f); return () => { subs.delete(f) } }, [])
  return state
}

/** An answer can be complete and still wrong, for example while the shop is being rebuilt. */
async function plausible(rows: CatRow[], loud: boolean) {
  const old = [...store.rows.values()].filter((r) => r.id > 0 && !r.gone)
  const hidden = (l: CatRow[]) => l.filter((r) => r.hidden).length
  const few = rows.length < old.length * 0.6, unhid = hidden(old) > 20 && hidden(rows) < hidden(old) * 0.2
  if (!few && !unhid) return
  const what = few ? `Butiken visar bara ${fmtInt(rows.length)} artiklar. Förra gången var det ${fmtInt(old.length)}.` : 'Butiken har slutat visa vilka produkter som är dolda, så samma vara kan hamna två gånger i listan.'
  if (loud && (await confirmText('Svaret från butiken ser fel ut', `${what} Använder du svaret ändras listan därefter. Dina antal och priser finns kvar.`, 'Använd ändå'))) return
  throw new Error(`${what} Inget har ändrats i listan.`)
}
/** New articles move the rows, so wait until nobody is typing in the list. */
async function untilIdle() {
  while (document.activeElement?.matches('.tbody .cell') && document.hasFocus()) {
    set({ text: 'Hämtat. Läggs in när du har skrivit klart i listan.' })
    await new Promise((r) => setTimeout(r, 300))
  }
}

export async function sync(loud: boolean) {
  if (state.busy) return
  set({ busy: true, done: 0, error: '', text: 'Hämtar produkter från butiken …' })
  try {
    const c = await fetchCatalog((done, total) => set({ done, total }))
    await plausible(c.rows, loud)
    await untilIdle()
    const rep = await store.applyCatalog(c)
    let extra = ''
    if (store.settings.wcKey) {
      set({ text: 'Hämtar inköpspris, EAN och saldo …', done: 0 })
      extra = await enrich(store.settings.wcKey, store.settings.wcSecret)
    }
    if (rep.countedOut.length) toast(`${pl(rep.countedOut.length, 'räknad artikel', 'räknade artiklar')} föll ur listan. Se Senaste hämtningen under Butiken.`, { bad: true })
    else if (loud || rep.added.length) toast(`Butiken är hämtad. ${pl(rep.added.length, 'ny artikel', 'nya artiklar')}.${extra}`)
  } catch (e) {
    set({ error: e instanceof Error ? e.message : String(e) })
    if (loud) toast(state.error, { bad: true })
  } finally { set({ busy: false, text: '' }) }
}

export async function enrich(key: string, secret: string) {
  const parentSkus = new Set([...store.rows.values()].filter((r) => r.parentSku && !store.reason(r)).map((r) => r.parentSku!))
  const parents = store.parentIds.filter(([sku]) => parentSkus.has(sku)).map(([, id]) => id)
  const got = await store.applyExtras(await fetchExtras(key, secret, parents, (done, total) => set({ done, total })))
  return ` ${pl(got.cost, 'inköpspris', 'inköpspriser')} och ${got.ean} EAN ifyllda.`
}
/** Checks a key and fetches once, without reading the whole catalogue again. */
export async function tryKey(key: string, secret: string) {
  set({ busy: true, done: 0, error: '', text: 'Hämtar inköpspris, EAN och saldo …' })
  try { return await enrich(key, secret) } finally { set({ busy: false, text: '' }) }
}
