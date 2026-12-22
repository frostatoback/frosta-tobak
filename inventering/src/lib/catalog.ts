import { cleanEan, codeOk } from './num.ts'
import type { Cat, CatRow } from './types.ts'

/** Left out of the stocktake: Outlet, Mix Pack, Start Paket (including their subcategories). */
export const DEFAULT_EXCLUDED = [3753, 3695, 2396]

/**
 * The shop keeps 29 hidden collection products from an older layout. Their variants also exist as
 * separate articles, so counting both would double the stock. These five are the exception: checked
 * against the catalogue 2026-12-22, they have no article of their own and must stay in the list.
 */
export const HIDDEN_WITHOUT_TWIN = new Set(['94554', '94662', '94674', '94259', '94397'])

/** When a product sits in several top categories, the first match here names its group. */
const GROUP_ORDER = ['E-juice', 'Engångsvape', 'Pod System', 'E-cigaretter', 'Vitt snus', 'Tillbehör', 'Nikotinfri', 'Nikotin']

/** Price campaigns are stored as categories in the shop ("K – 89", "5 pack – 199", "k-49-velo"). */
const isCampaign = (name: string) => /^(K\s*[–-]\s*\d|\d+\s*pack\b)/i.test(name)

export interface ShopProduct {
  id: number
  name: string
  sku: string
  type: string
  parent?: number
  variation?: string
  permalink: string
  prices: { price: string; currency_minor_unit?: number }
  categories: { id: number; name: string }[]
  images: { src: string; thumbnail: string; srcset?: string }[]
  is_in_stock: boolean
  global_unique_id?: string
}
export interface ShopCategory { id: number; name: string; parent: number; count: number }

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' }
export function decode(s: string): string {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
    })
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function thumb(p: ShopProduct): string {
  const im = p.images?.[0]
  if (!im) return ''
  const small = im.srcset?.split(',').map((s) => s.trim().split(' ')[0]).find((u) => u.includes('-150x150'))
  return small || im.thumbnail || im.src || ''
}

/** "Smak: Blue Razz Ice" -> "Blue Razz Ice"; several attributes are joined with a comma. */
const variantLabel = (v: string) =>
  decode(v).split(/,\s(?=[^,:]+:\s)/).map((s) => s.replace(/^[^:]+:\s*/, '')).join(', ')

export function buildCatalog(products: ShopProduct[], variations: ShopProduct[], categories: ShopCategory[], hiddenIds: Set<number>) {
  const cats: Cat[] = categories.map((c) => ({ id: c.id, name: decode(c.name), parent: c.parent, count: c.count }))
  const byId = new Map(cats.map((c) => [c.id, c]))
  const chain = (id: number) => {
    const out: Cat[] = []
    for (let c = byId.get(id); c && out.length < 10; c = byId.get(c.parent)) out.push(c)
    return out
  }
  const place = (p: ShopProduct) => {
    const chains = p.categories.map((c) => chain(c.id)).filter((c) => c.length && !isCampaign(c[c.length - 1].name))
    const roots = [...new Set(chains.map((c) => c[c.length - 1].name))]
    const group = GROUP_ORDER.find((g) => roots.includes(g)) ?? roots.sort((a, b) => a.localeCompare(b, 'sv'))[0] ?? 'Övrigt'
    // The deepest category under the group; at equal depth the one with fewest products is the most specific.
    const best = chains.filter((c) => c[c.length - 1].name === group && c.length > 1).sort((a, b) => b.length - a.length || a[0].count - b[0].count)[0]
    return { group, sub: best ? best[0].name : '', cats: [...new Set(p.categories.flatMap((c) => chain(c.id).map((x) => x.id)))] }
  }
  const row = (p: ShopProduct, over: Partial<CatRow>): CatRow => {
    const unit = p.prices?.currency_minor_unit ?? 2
    return {
      id: p.id, sku: p.sku, name: decode(p.name), img: thumb(p), link: p.permalink,
      price: Math.round(Number(p.prices?.price || 0) * 10 ** (2 - unit)), inStock: !!p.is_in_stock, ...(codeOk(p.global_unique_id ?? '') && { ean: cleanEan(p.global_unique_id!) }),
      hidden: hiddenIds.has(p.id), group: '', sub: '', cats: [], ...over,
    }
  }
  const kids = new Map<number, ShopProduct[]>()
  for (const v of variations) kids.set(v.parent!, [...(kids.get(v.parent!) ?? []), v])

  const rows: CatRow[] = []
  const orphans: string[] = []
  for (const p of products) {
    const where = place(p)
    const vs = p.type === 'variable' ? kids.get(p.id) ?? [] : []
    if (p.type === 'variable' && !vs.length) orphans.push(p.sku)
    // A collection product without readable variants is kept as one line rather than lost.
    if (!vs.length) rows.push(row(p, where))
    for (const v of vs) {
      rows.push(row(v, {
        ...where, name: `${decode(p.name)} – ${variantLabel(v.variation ?? '')}`, img: thumb(v) || thumb(p),
        hidden: hiddenIds.has(p.id), parentSku: p.sku, parentId: p.id, sku: v.sku || p.sku,
      }))
    }
  }
  return { rows, cats, orphans }
}
