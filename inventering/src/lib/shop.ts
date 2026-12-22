import { buildCatalog, type ShopCategory, type ShopProduct } from './catalog.ts'
import { cleanEan } from './num.ts'

export const SHOP = 'https://vapespecialisten.se'

declare global {
  interface Window {
    xvBack?: () => boolean
    XVNative?: {
      saveFile(name: string, mime: string, base64: string): string
      openFile(uri: string, mime: string): void
      shareFile(uri: string, mime: string): void
      beep(ok: boolean): void
      keyboardSettings?(): void
    }
  }
}
export const native = () => (typeof window !== 'undefined' ? window.XVNative : undefined)

/**
 * The shop's public product API refuses other websites (CORS). The Android app fetches it natively under /shop,
 * the dev server proxies the same path, and a copy hosted on vapespecialisten.se is same-origin already.
 */
export function shopBase(): string {
  if (typeof window === 'undefined') return SHOP
  const { hostname, origin } = window.location
  if (native() || hostname === 'localhost' || hostname === '127.0.0.1') return `${origin}/shop`
  return /(^|\.)vapespecialisten\.se$/.test(hostname) ? origin : SHOP
}

export class ShopError extends Error {
  kind: 'net' | 'auth' | 'incomplete' | 'http'
  constructor(kind: 'net' | 'auth' | 'incomplete' | 'http', msg: string) {
    super(msg)
    this.kind = kind
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function get<T>(path: string, auth = ''): Promise<{ data: T; total: number; pages: number }> {
  let last: unknown
  for (let attempt = 0; attempt < 4; attempt++) {
    // No point in trying again while the tablet itself is offline.
    if (attempt && typeof navigator !== 'undefined' && navigator.onLine === false) break
    if (attempt) await wait(900 * attempt)
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 25_000)
    try {
      const res = await fetch(`${shopBase()}/wp-json/${path}`, {
        cache: 'no-store', signal: ctl.signal, credentials: 'omit', headers: auth ? { Authorization: auth } : {},
      })
      // The Android app answers itself when the tablet has no contact with the shop.
      if (res.headers.get('x-xv-offline')) throw new TypeError('offline')
      if (res.status === 401 || res.status === 403) throw new ShopError('auth', 'Butiken godkände inte nyckeln. Kontrollera att den är rätt inklistrad och har behörigheten Läs.')
      if (!res.ok) throw new ShopError('http', `Butiken svarade med fel ${res.status}.`)
      let data: T
      try { data = (await res.json()) as T } catch { throw new ShopError('http', 'Butiken svarade, men inte med produkter. Den kan vara i underhållsläge. Försök igen om en stund.') }
      return { data, total: Number(res.headers.get('x-wp-total') ?? -1), pages: Number(res.headers.get('x-wp-totalpages') ?? -1) }
    } catch (e) {
      last = e
      if (e instanceof ShopError && e.kind === 'auth') throw e
    } finally {
      clearTimeout(timer)
    }
  }
  if (last instanceof ShopError) throw last
  if (shopBase() === SHOP && navigator.onLine) throw new ShopError('net', 'Butiken släpper bara in appen när den ligger på vapespecialisten.se eller är installerad som Android-app. Listan som redan finns fungerar ändå.')
  throw new ShopError('net', 'Ingen kontakt med vapespecialisten.se. Kontrollera nätet och försök igen.')
}

async function pool<T>(jobs: (() => Promise<T>)[], size = 4): Promise<T[]> {
  const out: T[] = new Array(jobs.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++
      out[i] = await jobs[i]()
    }
  }))
  return out
}

const F = '_fields=id,name,sku,type,parent,variation,permalink,prices,categories,images,is_in_stock,global_unique_id'

/** Reads the whole catalogue. Throws rather than returning a partial one. */
export async function fetchCatalog(progress: (done: number, total: number) => void) {
  const url = (q: string, page: number) => `wc/store/v1/products?per_page=100&orderby=id&order=asc&page=${page}&${q}${F}`
  let done = 0, total = 40
  const tick = <T,>(p: Promise<T>) => p.then((r) => (progress(++done, total), r))
  const all = async (q: string) => {
    const first = await tick(get<ShopProduct[]>(url(q, 1)))
    if (first.total < 0 || !Array.isArray(first.data)) throw new ShopError('incomplete', 'Butiken lämnade ett oväntat svar. Inget har ändrats i listan.')
    return { first, rest: Array.from({ length: Math.max(0, first.pages - 1) }, (_, i) => () => tick(get<ShopProduct[]>(url(q, i + 2)))) }
  }
  const [prod, vars, hid, cat1] = await Promise.all([
    all(''), all('type=variation&'),
    tick(get<{ id: number }[]>('wc/store/v1/products?per_page=100&catalog_visibility=hidden&_fields=id')),
    tick(get<ShopCategory[]>('wc/store/v1/products/categories?per_page=100&page=1&_fields=id,name,parent,count')),
  ])
  const catPages = Math.max(1, cat1.pages), hidPages = Math.max(1, hid.pages)
  total = prod.first.pages + vars.first.pages + catPages + hidPages
  const more = await pool<{ data: unknown }>([
    ...prod.rest, ...vars.rest,
    ...Array.from({ length: catPages - 1 }, (_, i) => () => tick(get<unknown>(`wc/store/v1/products/categories?per_page=100&page=${i + 2}&_fields=id,name,parent,count`))),
    ...Array.from({ length: hidPages - 1 }, (_, i) => () => tick(get<unknown>(`wc/store/v1/products?per_page=100&catalog_visibility=hidden&page=${i + 2}&_fields=id`))),
  ])
  const a = prod.rest.length, b = a + vars.rest.length, c = b + catPages - 1
  const uniq = <T extends { id: number }>(l: T[]) => [...new Map(l.map((x) => [x.id, x])).values()]
  const flat = <T,>(r: { data: unknown }[]) => r.flatMap((x) => x.data as T[])
  const products = uniq([...prod.first.data, ...flat<ShopProduct>(more.slice(0, a))])
  const variations = uniq([...vars.first.data, ...flat<ShopProduct>(more.slice(a, b))])
  const categories = uniq([...cat1.data, ...flat<ShopCategory>(more.slice(b, c))])
  const hidden = new Set([...hid.data, ...flat<{ id: number }>(more.slice(c))].map((x) => x.id))
  if (!products.length || !categories.length) throw new ShopError('incomplete', 'Butiken svarade utan produkter eller kategorier. Inget har ändrats i listan. Försök igen om en stund.')
  if (products.length < prod.first.total || variations.length < vars.first.total || (cat1.total > 0 && categories.length < cat1.total)) {
    throw new ShopError('incomplete', `Bara ${products.length} av ${prod.first.total} produkter kom fram. Inget har ändrats i listan. Försök igen.`)
  }
  return { ...buildCatalog(products, variations, categories, hidden), shopTotal: products.length }
}

export interface Extra { id: number; cost: number | null; ean: string; qty: number | null }

interface V3 {
  id: number; type: string
  manage_stock?: boolean | 'parent'; stock_quantity?: number | null
  global_unique_id?: string
  cost_of_goods_sold?: { total_value?: number; values?: { defined_value?: number | null; effective_value?: number | null }[] }
  meta_data?: { key: string; value: unknown }[]
}
const COST_KEYS = ['_wc_cog_cost', '_alg_wc_cog_cost', '_purchase_price', 'purchase_price', '_cost_price', '_op_cost_price', '_wcj_purchase_price']
const EAN_KEYS = ['_ean', 'ean', '_alg_ean', '_wpm_gtin_code', '_gtin', 'gtin', '_ts_gtin', 'hwp_product_gtin', 'hwp_var_gtin', '_barcode', 'barcode', '_rank_math_gtin_code']

export function readExtra(p: V3): Extra {
  const meta = new Map((p.meta_data ?? []).map((m) => [m.key, String(m.value ?? '').trim()]))
  const num = (v: unknown) => { const n = Number(String(v ?? '').replace(',', '.')); return n > 0 ? Math.round(n * 100) : null }
  const cost = num(p.cost_of_goods_sold?.total_value) ?? COST_KEYS.map((k) => num(meta.get(k))).find((n) => n != null) ?? null
  const ean = [p.global_unique_id, ...EAN_KEYS.map((k) => meta.get(k))].map((s) => cleanEan(s ?? '')).find((s) => /^\d{8,14}$/.test(s)) ?? ''
  return { id: p.id, cost, ean, qty: p.manage_stock === true && typeof p.stock_quantity === 'number' ? p.stock_quantity : null }
}

/** Purchase price, EAN and stock level are private in the shop and need a read-only WooCommerce key. */
export async function fetchExtras(key: string, secret: string, parentIds: number[], progress: (done: number, total: number) => void): Promise<Extra[]> {
  const auth = `Basic ${btoa(`${key.trim()}:${secret.trim()}`)}`
  const f = '_fields=id,type,manage_stock,stock_quantity,global_unique_id,cost_of_goods_sold,meta_data'
  const url = (page: number) => `wc/v3/products?per_page=100&orderby=id&order=asc&page=${page}&${f}`
  let done = 0
  const first = await get<V3[]>(url(1), auth)
  const total = Math.max(1, first.pages) + parentIds.length
  progress(++done, total)
  const step = (path: string) => () => get<V3[]>(path, auth).then((r) => (progress(++done, total), r.data))
  const variations = (id: number) => async () => {
    const path = (page: number) => `wc/v3/products/${id}/variations?per_page=100&page=${page}&${f}`
    const one = await get<V3[]>(path(1), auth), out = [...one.data]
    for (let p = 2; p <= one.pages; p++) out.push(...(await get<V3[]>(path(p), auth)).data)
    progress(++done, total)
    return out
  }
  const rest = await pool([
    ...Array.from({ length: Math.max(0, first.pages - 1) }, (_, i) => step(url(i + 2))),
    ...parentIds.map(variations),
  ])
  return [first.data, ...rest].flat().map(readExtra)
}
