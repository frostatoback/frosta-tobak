import { useEffect, useState } from 'preact/hooks'
import { fetchCatalog, fetchExtras } from '../lib/shop.ts'
import { store } from '../lib/store.ts'
import { toast } from './kit.tsx'

const state = { busy: false, done: 0, total: 40, text: '', error: '' }
const subs = new Set<() => void>()
const set = (v: Partial<typeof state>) => { Object.assign(state, v); subs.forEach((f) => f()) }
export function syncState() {
  const [, tick] = useState(0)
  useEffect(() => { const f = () => tick((n) => n + 1); subs.add(f); return () => { subs.delete(f) } }, [])
  return state
}

export async function sync(loud: boolean) {
  if (state.busy) return
  set({ busy: true, done: 0, error: '', text: 'Hämtar produkter från butiken …' })
  try {
    const c = await fetchCatalog((done, total) => set({ done, total }))
    const rep = await store.applyCatalog(c)
    let extra = ''
    if (store.settings.wcKey) {
      set({ text: 'Hämtar inköpspris, EAN och saldo …', done: 0 })
      extra = await enrich(store.settings.wcKey, store.settings.wcSecret)
    }
    if (rep.countedOut.length) toast(`${rep.countedOut.length} räknade artiklar föll ur listan. Se Senaste hämtningen under Butiken.`, { bad: true })
    else if (loud || rep.added.length) toast(`Butiken är hämtad. ${rep.added.length} nya artiklar.${extra}`)
  } catch (e) {
    set({ error: e instanceof Error ? e.message : String(e) })
    if (loud) toast(state.error, { bad: true })
  } finally { set({ busy: false, text: '' }) }
}

export async function enrich(key: string, secret: string) {
  const parentSkus = new Set([...store.rows.values()].filter((r) => r.parentSku && !store.reason(r)).map((r) => r.parentSku!))
  const parents = store.parentIds.filter(([sku]) => parentSkus.has(sku)).map(([, id]) => id)
  const got = await store.applyExtras(await fetchExtras(key, secret, parents, (done, total) => set({ done, total })))
  return ` ${got.cost} inköpspriser och ${got.ean} EAN ifyllda.`
}
/** Checks a key and fetches once, without reading the whole catalogue again. */
export async function tryKey(key: string, secret: string) {
  set({ busy: true, done: 0, error: '', text: 'Hämtar inköpspris, EAN och saldo …' })
  try { return await enrich(key, secret) } finally { set({ busy: false, text: '' }) }
}
