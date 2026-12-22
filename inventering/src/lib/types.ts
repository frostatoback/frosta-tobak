/** An article as the shop lists it. Replaced on every sync; never edited by hand (except own articles, id < 0). */
export interface CatRow {
  id: number
  sku: string
  name: string
  group: string
  sub: string
  img: string
  /** Shop price incl. VAT, in öre. */
  price: number
  inStock: boolean
  link: string
  /** Own category ids plus all ancestors, so exclusions can be decided without a new sync. */
  cats: number[]
  hidden: boolean
  parentSku?: string
  parentId?: number
  gone?: boolean
  /** EAN from the shop's public product data, when someone has filled it in there. */
  ean?: string
  /** Stock level reported by the shop (needs API key). Reference only, never used in the sum. */
  shopQty?: number | null
}

/** What we know about an article that the shop does not publish. Survives syncs and follows into next year. */
export interface Article {
  id: number
  cost: number | null
  eanUnit: string
  eanPack: string
  packSize: number | null
  include: '' | 'in' | 'out'
}

export interface Count {
  inv: string
  id: number
  lager: number | null
  butik: number | null
  at: number
}

/** A scanned code that is not linked to an article yet, with how many times it was scanned in each place. */
export interface Waiting { code: string; lager: number; butik: number }

export interface SnapLine {
  id: number
  sku: string
  name: string
  group: string
  sub: string
  lager: number | null
  butik: number | null
  eanPack: string
  eanUnit: string
  cost: number | null
}

export interface Inventory {
  id: string
  closing: string
  bilaga: string
  madeBy: string
  attestedBy: string
  madeDate: string
  created: number
  lockedAt?: number
  /** Frozen lines, written when the inventory is locked. */
  snap?: SnapLine[]
  /** Names of the categories left out when it was locked. */
  snapExcluded?: string[]
}

export interface Line extends SnapLine {
  row: CatRow | null
}

export interface Cat {
  id: number
  name: string
  parent: number
  count: number
}

export interface SyncReport {
  at: number
  shopTotal: number
  added: string[]
  gone: string[]
  renamed: string[]
  /** Counted articles that a category change moved out of the list. */
  countedOut: string[]
  enriched?: { cost: number; ean: number; qty: number }
}
