import { openDB, type DBSchema, type IDBPDatabase, type StoreNames } from 'idb'
import { useEffect, useState } from 'preact/hooks'
import { DEFAULT_EXCLUDED, HIDDEN_WITHOUT_TWIN } from './catalog.ts'
import { cleanEan, eanKey, isoDate } from './num.ts'
import type { Article, Cat, CatRow, Count, Inventory, Line, SnapLine, SyncReport, Waiting } from './types.ts'

interface Schema extends DBSchema {
  catalog: { key: number; value: CatRow }
  articles: { key: number; value: Article }
  inventories: { key: string; value: Inventory }
  counts: { key: [string, number]; value: Count; indexes: { inv: string } }
  meta: { key: string; value: unknown }
}

export interface Settings {
  excluded: number[]
  wcKey: string
  wcSecret: string
  sound: boolean
}
export interface Backup {
  app: 'xvapes-inventering'
  version: 1
  at: number
  catalog: CatRow[]
  articles: Article[]
  inventories: Inventory[]
  counts: Count[]
  cats: Cat[]
  settings: Omit<Settings, 'wcKey' | 'wcSecret'>
  waiting: Record<string, Waiting[]>
  active: string
  report: SyncReport | null
}

const blankArticle = (id: number): Article => ({ id, cost: null, eanUnit: '', eanPack: '', packSize: null, include: '' })
const sv = new Intl.Collator('sv', { numeric: true })
export const OWN_GROUP = 'Egna artiklar'
export const GROUPS = ['E-juice', 'Engångsvape', 'Pod System', 'E-cigaretter', 'Vitt snus', 'Tillbehör', 'Nikotinfri', 'Nikotin', 'Övrigt', OWN_GROUP]
const groupRank = (g: string) => { const i = GROUPS.indexOf(g); return i < 0 ? GROUPS.length - 2.5 : i }
export const byGroup = (a: string, b: string) => groupRank(a) - groupRank(b) || sv.compare(a, b)

export function defaultClosing(now = new Date()): string {
  // Until the summer the stocktake most likely concerns the year that just ended.
  return `${now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1}-12-31`
}

export const lineQty = (l: SnapLine) => (l.lager ?? 0) + (l.butik ?? 0)
export const lineTotal = (l: SnapLine) => (l.cost == null ? null : lineQty(l) * l.cost)
export const isCounted = (l: SnapLine) => l.lager != null || l.butik != null

export interface Totals { n: number; counted: number; lager: number; butik: number; sum: number; noCost: number }
export function totals(lines: Iterable<SnapLine>): Totals {
  const t: Totals = { n: 0, counted: 0, lager: 0, butik: 0, sum: 0, noCost: 0 }
  for (const l of lines) {
    t.n++
    if (isCounted(l)) t.counted++
    t.lager += l.lager ?? 0
    t.butik += l.butik ?? 0
    if (lineQty(l) > 0) {
      if (l.cost == null) t.noCost++
      else t.sum += lineQty(l) * l.cost
    }
  }
  return t
}

export class Store {
  db!: IDBPDatabase<Schema>
  rows = new Map<number, CatRow>()
  arts = new Map<number, Article>()
  counts = new Map<number, Count>()
  invs: Inventory[] = []
  active = ''
  cats: Cat[] = []
  settings: Settings = { excluded: DEFAULT_EXCLUDED, wcKey: '', wcSecret: '', sound: true }
  report: SyncReport | null = null
  lastBackup = 0
  saveError = ''
  /** Bumped when the set of articles or their names change, not on counting. */
  listV = 0
  private subs = new Set<() => void>()
  private lineCache = new Map<number, Line>()
  private linesMemo: Line[] | null = null

  /** The latest price set on many articles at once, kept so it can be undone. */
  lastBulk: { cost: number; before: Map<number, number | null> } | null = null
  private waits: Record<string, Waiting[]> = {}
  /** Set when another window has taken over. Nothing is written after that. */
  lost = false

  subscribe(f: () => void) { this.subs.add(f); return () => { this.subs.delete(f) } }
  private emit() { this.linesMemo = null; for (const f of [...this.subs]) f() }

  /** Commits at once instead of waiting for the page, so a value is kept even if the app is closed in the same moment. */
  private put<K extends StoreNames<Schema>>(name: K, v: Schema[K]['value'], key?: Schema[K]['key']) {
    const tx = this.db.transaction(name, 'readwrite')
    void tx.store.put(v, key as never).catch(() => {})
    tx.commit()
    return tx.done
  }
  private del<K extends StoreNames<Schema>>(name: K, key: Schema[K]['key']) {
    const tx = this.db.transaction(name, 'readwrite')
    void tx.store.delete(key).catch(() => {})
    tx.commit()
    return tx.done
  }

  private write(p: Promise<unknown>) {
    p.then(
      () => { if (this.saveError) { this.saveError = ''; this.emit() } },
      (e) => { this.saveError = e instanceof Error ? e.message : String(e); this.emit() },
    )
    return p
  }

  async open(name = 'xv-inventering') {
    this.db = await openDB<Schema>(name, 1, {
      upgrade(db) {
        db.createObjectStore('catalog', { keyPath: 'id' })
        db.createObjectStore('articles', { keyPath: 'id' })
        db.createObjectStore('inventories', { keyPath: 'id' })
        db.createObjectStore('counts', { keyPath: ['inv', 'id'] }).createIndex('inv', 'inv')
        db.createObjectStore('meta')
      },
    })
    await this.load()
  }

  private async load() {
    const meta = async <T,>(k: string, d: T) => ((await this.db.get('meta', k)) as T | undefined) ?? d
    this.rows = new Map((await this.db.getAll('catalog')).map((r) => [r.id, r]))
    this.arts = new Map((await this.db.getAll('articles')).map((r) => [r.id, r]))
    this.invs = (await this.db.getAll('inventories')).sort((a, b) => b.created - a.created)
    this.cats = await meta<Cat[]>('cats', [])
    this.settings = { ...this.settings, ...(await meta<Partial<Settings>>('settings', {})) }
    this.report = await meta<SyncReport | null>('report', null)
    this.lastBackup = await meta('lastBackup', 0)
    this.waits = await meta<Record<string, Waiting[]>>('waiting', {})
    if (!this.invs.length) await this.newInventory({})
    else await this.setActive(await meta('active', this.invs[0].id))
    this.lineCache.clear()
    this.listV++
    this.emit()
  }

  get inv(): Inventory { return this.invs.find((i) => i.id === this.active) ?? this.invs[0] }
  /** True for a locked inventory, and for everything once another window has taken over. */
  get locked() { return this.lost || !!this.inv?.lockedAt }

  async setActive(id: string) {
    this.active = this.invs.some((i) => i.id === id) ? id : this.invs[0].id
    this.counts = new Map((await this.db.getAllFromIndex('counts', 'inv', this.active)).map((c) => [c.id, c]))
    this.lineCache.clear()
    this.listV++
    this.write(this.put('meta', this.active, 'active'))
    this.emit()
  }

  async newInventory(v: Partial<Inventory>) {
    const prev = this.invs[0]
    const inv: Inventory = {
      id: `inv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      closing: defaultClosing(), bilaga: '', madeBy: prev?.madeBy ?? '', attestedBy: prev?.attestedBy ?? '',
      madeDate: isoDate(), created: Date.now(), ...v,
    }
    await this.write(this.put('inventories', inv))
    this.invs = [inv, ...this.invs]
    await this.setActive(inv.id)
  }

  patchInv(v: Partial<Inventory>) {
    if (this.locked && !('lockedAt' in v)) return
    const next = { ...this.inv, ...v }
    this.invs = this.invs.map((i) => (i.id === next.id ? next : i))
    this.write(this.put('inventories', next))
    this.emit()
  }

  lock() {
    if (this.locked) return
    const snap: SnapLine[] = this.lines().map(({ row: _row, ...l }) => l)
    this.patchInv({ lockedAt: Date.now(), snap, snapExcluded: this.excludedNames() })
    this.listV++
    this.emit()
  }
  unlock() {
    this.patchInv({ lockedAt: undefined, snap: undefined, snapExcluded: undefined })
    this.lineCache.clear()
    this.listV++
    this.emit()
  }
  async deleteInventory(id: string) {
    const tx = this.db.transaction(['inventories', 'counts'], 'readwrite')
    await tx.objectStore('inventories').delete(id)
    for (const k of await tx.objectStore('counts').index('inv').getAllKeys(id)) await tx.objectStore('counts').delete(k)
    await tx.done
    this.invs = this.invs.filter((i) => i.id !== id)
    this.saveWaits(({ [id]: _gone, ...rest }) => rest)
    if (!this.invs.length) await this.newInventory({})
    else await this.setActive(this.active === id ? this.invs[0].id : this.active)
  }

  catName(id: number) { return this.cats.find((c) => c.id === id)?.name ?? { 3753: 'Outlet', 3695: 'Mix Pack', 2396: 'Start Paket' }[id] ?? `Kategori ${id}` }
  /** Category names currently left out; for a locked inventory, those that applied when it was locked. */
  excludedNames(): string[] { return this.inv?.snapExcluded ?? this.settings.excluded.map((id) => this.catName(id)) }

  /** Why an article is not part of the list. Empty string = it is included. */
  reason(r: CatRow): string {
    const a = this.arts.get(r.id)
    if (a?.include === 'out') return 'Borttagen av dig'
    if (a?.include === 'in') return ''
    const ex = this.settings.excluded.find((id) => r.cats.includes(id))
    if (ex) return this.catName(ex)
    if (r.hidden && !HIDDEN_WITHOUT_TWIN.has(r.parentSku ?? r.sku)) return 'Dold dubblett'
    if (r.gone && !this.counts.has(r.id)) return r.id < 0 ? 'Borttagen av dig' : 'Finns inte längre i butiken'
    return ''
  }

  private toLine(r: CatRow): Line {
    const hit = this.lineCache.get(r.id)
    if (hit) return hit
    const a = this.arts.get(r.id), c = this.counts.get(r.id)
    const l: Line = {
      id: r.id, sku: r.sku, name: r.name, group: r.group, sub: r.sub, lager: c?.lager ?? null, butik: c?.butik ?? null,
      eanPack: a?.eanPack ?? '', eanUnit: a?.eanUnit ?? '', cost: a?.cost ?? null, row: r,
    }
    this.lineCache.set(r.id, l)
    return l
  }

  /** Every line in the active inventory, sorted by group, subgroup and name. */
  lines(): Line[] {
    return (this.linesMemo ??= this.inv?.snap ? this.inv.snap.map((s) => ({ ...s, row: this.rows.get(s.id) ?? null })) : this.liveLines())
  }
  /** The lines as they would be without a lock: current articles, prices and names. */
  liveLines(): Line[] {
    return [...this.rows.values()].filter((r) => !this.reason(r)).map((r) => this.toLine(r))
      .sort((a, b) => byGroup(a.group, b.group) || sv.compare(a.sub, b.sub) || sv.compare(a.name, b.name))
  }
  /** Lines with stock that would leave the list if this category were excluded too. */
  stockIn(cat: number): Line[] {
    return this.locked ? [] : this.lines().filter((l) => isCounted(l) && l.row?.cats.includes(cat) && this.arts.get(l.id)?.include !== 'in')
  }
  line(id: number): Line | undefined {
    if (this.inv?.snap) return this.lines().find((l) => l.id === id)
    const r = this.rows.get(id)
    return r && this.toLine(r)
  }
  /** [sku, id] for collection products, whose variants are read separately in the private API. */
  get parentIds(): [string, number][] {
    return [...new Map([...this.rows.values()].filter((r) => r.parentSku && r.parentId).map((r) => [r.parentSku!, r.parentId!]))]
  }
  excludedRows() {
    return [...this.rows.values()].map((r) => ({ r, why: this.reason(r) })).filter((x) => x.why)
      .sort((a, b) => sv.compare(a.why, b.why) || sv.compare(a.r.name, b.r.name))
  }

  setCount(id: number, field: 'lager' | 'butik', v: number | null) {
    if (this.locked) return
    const c: Count = { ...(this.counts.get(id) ?? { inv: this.active, id, lager: null, butik: null, at: 0 }), at: Date.now() }
    if (c[field] === v) return
    c[field] = v
    this.lineCache.delete(id)
    if (c.lager == null && c.butik == null) {
      this.counts.delete(id)
      this.write(this.del('counts', [c.inv, id]))
    } else {
      this.counts.set(id, c)
      this.write(this.put('counts', c))
    }
    this.emit()
  }
  addCount(id: number, field: 'lager' | 'butik', n: number) {
    this.setCount(id, field, Math.min(999999, Math.max(0, (this.counts.get(id)?.[field] ?? 0) + n)))
  }

  /** Takes back a scan. An article that was not counted before becomes not counted again. */
  takeBack(id: number, field: 'lager' | 'butik', n: number, before: number | null) {
    const v = (this.counts.get(id)?.[field] ?? 0) - n
    this.setCount(id, field, v <= 0 ? (before == null ? null : 0) : v)
  }

  /** Scanned codes in this inventory that nobody has linked yet. Saved at once, so no scan is lost silently. */
  get waiting(): Waiting[] { return this.waits[this.active] ?? [] }
  setWaiting(w: Waiting) {
    if (this.locked) return
    const rest = this.waiting.filter((x) => x.code !== w.code)
    this.saveWaits((all) => ({ ...all, [this.active]: w.lager + w.butik > 0 ? [...rest, w] : rest }))
  }
  private saveWaits(f: (all: Record<string, Waiting[]>) => Record<string, Waiting[]>) {
    this.waits = f(this.waits)
    this.write(this.put('meta', this.waits, 'waiting'))
    this.emit()
  }

  article(id: number) { return this.arts.get(id) ?? blankArticle(id) }
  patchArticle(id: number, v: Partial<Article>) {
    if (this.locked) return
    const a = { ...this.article(id), ...v, id }
    this.arts.set(id, a)
    this.lineCache.delete(id)
    if ('include' in v) this.listV++
    this.write(this.put('articles', a))
    this.emit()
  }
  /** Returns false if the inventory is locked and nothing was changed. */
  async patchMany(list: { id: number; art?: Partial<Article>; count?: Partial<Pick<Count, 'lager' | 'butik'>> }[]) {
    if (this.locked || this.lost) return false
    const tx = this.db.transaction(['articles', 'counts'], 'readwrite')
    for (const { id, art, count } of list) {
      if (art) {
        const a = { ...this.article(id), ...art, id }
        this.arts.set(id, a)
        void tx.objectStore('articles').put(a)
      }
      if (count) {
        const c = { ...(this.counts.get(id) ?? { inv: this.active, id, lager: null, butik: null }), ...count, at: Date.now() } as Count
        this.counts.set(id, c)
        void tx.objectStore('counts').put(c)
      }
      this.lineCache.delete(id)
    }
    await this.write(tx.done)
    this.listV++
    this.emit()
    return true
  }
  async setCostMany(ids: number[], cost: number) {
    const before = new Map(ids.map((id) => [id, this.article(id).cost]))
    if (!(await this.patchMany(ids.map((id) => ({ id, art: { cost } }))))) return false
    this.lastBulk = { cost, before }
    this.emit()
    return true
  }
  /** Puts the earlier prices back, except where someone has typed a new price since. */
  async undoBulk() {
    const b = this.lastBulk
    if (!b || !(await this.patchMany([...b.before].filter(([id]) => this.article(id).cost === b.cost).map(([id, cost]) => ({ id, art: { cost } }))))) return false
    this.lastBulk = null
    this.emit()
    return true
  }

  private usedEans() { return new Set([...this.arts.values()].flatMap((a) => [a.eanUnit, a.eanPack]).filter(Boolean).map(eanKey)) }
  findEan(code: string): { id: number; pack: boolean } | null {
    const k = eanKey(code)
    if (!k) return null
    let out: { id: number; pack: boolean } | null = null
    for (const a of this.arts.values()) {
      const pack = !!a.eanPack && eanKey(a.eanPack) === k
      if (!pack && !(a.eanUnit && eanKey(a.eanUnit) === k)) continue
      const r = this.rows.get(a.id)
      if (!r) continue
      const hit = { id: a.id, pack }
      if (!this.reason(r)) return hit
      out ??= hit
    }
    return out
  }
  /** Saves an EAN. Returns the article that already uses it instead, if any. */
  setEan(id: number, field: 'eanUnit' | 'eanPack', raw: string): CatRow | null {
    const code = cleanEan(raw)
    if (code) {
      for (const a of this.arts.values()) {
        const other = field === 'eanUnit' ? 'eanPack' : 'eanUnit'
        const clash = a.id === id ? a[other] && eanKey(a[other]) === eanKey(code) : [a.eanUnit, a.eanPack].some((e) => e && eanKey(e) === eanKey(code))
        const r = clash ? this.rows.get(a.id) : null
        if (r) return r
      }
    }
    if (this.article(id)[field] !== code) this.patchArticle(id, { [field]: code })
    return null
  }

  saveOwn(v: { id?: number; name: string; sku: string }) {
    const id = v.id ?? -Date.now()
    const r: CatRow = { id, sku: v.sku, name: v.name, group: OWN_GROUP, sub: '', img: '', price: 0, inStock: true, link: '', cats: [], hidden: false }
    this.rows.set(id, r)
    this.lineCache.delete(id)
    this.listV++
    this.write(this.put('catalog', r))
    this.emit()
    return id
  }
  /** Other inventories, not locked, where this article has been counted. */
  async countedElsewhere(id: number) {
    const hit: Inventory[] = []
    for (const i of this.invs) if (i.id !== this.active && !i.lockedAt && (await this.db.get('counts', [i.id, id]))) hit.push(i)
    return hit
  }
  /** Removes an own article. If another open inventory has counted it, it stays there with its price. */
  async deleteOwn(id: number) {
    const r = this.rows.get(id)
    if (this.locked || !r) return
    const keep = (await this.countedElsewhere(id)).length > 0
    this.counts.delete(id)
    if (keep) this.rows.set(id, { ...r, gone: true })
    else { this.rows.delete(id); this.arts.delete(id) }
    this.lineCache.delete(id)
    this.write(Promise.all([
      this.del('counts', [this.active, id]),
      ...(keep ? [this.put('catalog', { ...r, gone: true })] : [this.del('catalog', id), this.del('articles', id)]),
    ]))
    this.listV++
    this.emit()
  }
  /** Brings an article back into the list. */
  include(id: number) {
    const r = this.rows.get(id)
    if (id < 0 && r?.gone) {
      const nr = { ...r, gone: false }
      this.rows.set(id, nr)
      this.write(this.put('catalog', nr))
    }
    this.patchArticle(id, { include: 'in' })
  }

  patchSettings(v: Partial<Settings>) {
    this.settings = { ...this.settings, ...v }
    if (v.excluded) { this.listV++ }
    this.write(this.put('meta', this.settings, 'settings'))
    this.emit()
  }

  /** Takes in a complete catalogue from the shop. Typed values live in other stores and are never touched. */
  async applyCatalog(fresh: { rows: CatRow[]; cats: Cat[]; shopTotal: number }, opt: { seed?: boolean; at?: number } = {}) {
    if (this.lost) throw new Error('Appen används i ett annat fönster.')
    const first = ![...this.rows.keys()].some((id) => id > 0)
    const countedBefore = this.locked ? [] : [...this.counts.keys()].filter((id) => this.rows.has(id) && !this.reason(this.rows.get(id)!))
    const rep: SyncReport = { at: opt.at ?? Date.now(), shopTotal: fresh.shopTotal, added: [], gone: [], renamed: [], countedOut: [] }
    const next = new Map<number, CatRow>()
    for (const [id, r] of this.rows) if (id < 0) next.set(id, r)
    const label = (r: CatRow) => `${r.sku}  ${r.name}`
    const wasOut = new Set([...this.rows.values()].filter((r) => !r.gone && this.reason(r)).map((r) => r.id))
    this.cats = fresh.cats
    for (const r of fresh.rows) {
      const old = this.rows.get(r.id)
      next.set(r.id, { ...r, shopQty: old?.shopQty })
      if (first) continue
      if (!old || old.gone || wasOut.has(r.id)) { if (!this.reason(r)) rep.added.push(label(r)) }
      else if (old.name !== r.name || old.sku !== r.sku) rep.renamed.push(`${label(old)}  →  ${label(r)}`)
    }
    for (const [id, old] of this.rows) {
      if (id < 0 || next.has(id)) continue
      if (!old.gone && !this.reason(old)) rep.gone.push(label(old))
      next.set(id, { ...old, gone: true })
    }
    this.rows = next
    rep.countedOut = countedBefore.filter((id) => this.reason(next.get(id)!)).map((id) => `${label(next.get(id)!)}  (${this.reason(next.get(id)!)})`)
    this.report = rep
    this.lineCache.clear()
    this.listV++
    const tx = this.db.transaction(['catalog', 'articles', 'meta'], 'readwrite')
    const used = this.usedEans()
    for (const r of fresh.rows) {
      const a = this.article(r.id)
      if (!r.ean || a.eanUnit || used.has(eanKey(r.ean))) continue
      used.add(eanKey(r.ean))
      this.arts.set(r.id, { ...a, eanUnit: r.ean })
      void tx.objectStore('articles').put({ ...a, eanUnit: r.ean })
    }
    void tx.objectStore('catalog').clear()
    for (const r of next.values()) void tx.objectStore('catalog').put(r)
    void tx.objectStore('meta').put(fresh.cats, 'cats')
    void tx.objectStore('meta').put(rep, 'report')
    await this.write(tx.done)
    this.emit()
    return rep
  }

  /** Fills in empty fields from the shop's private data. What someone typed on the tablet always wins. */
  async applyExtras(list: { id: number; cost: number | null; ean: string; qty: number | null }[]) {
    if (this.lost) throw new Error('Appen används i ett annat fönster.')
    const got = { cost: 0, ean: 0, qty: 0 }
    const tx = this.db.transaction(['articles', 'catalog', 'meta'], 'readwrite')
    const used = this.usedEans()
    for (const x of list) {
      const r = this.rows.get(x.id)
      if (!r) continue
      if (x.qty !== null) got.qty++
      if (r.shopQty !== x.qty) {
        const nr = { ...r, shopQty: x.qty }
        this.rows.set(x.id, nr)
        void tx.objectStore('catalog').put(nr)
      }
      const a = { ...this.article(x.id) }
      let hit = false
      if (a.cost == null && x.cost != null) { a.cost = x.cost; got.cost++; hit = true }
      if (!a.eanUnit && x.ean && !used.has(eanKey(x.ean))) { a.eanUnit = x.ean; used.add(eanKey(x.ean)); got.ean++; hit = true }
      if (hit) { this.arts.set(x.id, a); void tx.objectStore('articles').put(a) }
    }
    if (this.report) { this.report = { ...this.report, enriched: got }; void tx.objectStore('meta').put(this.report, 'report') }
    await this.write(tx.done)
    this.lineCache.clear()
    this.emit()
    return got
  }

  async backup(): Promise<Backup> {
    const { wcKey: _k, wcSecret: _s, ...settings } = this.settings
    return {
      app: 'xvapes-inventering', version: 1, at: Date.now(), settings, waiting: this.waits, active: this.active, cats: this.cats, report: this.report,
      catalog: await this.db.getAll('catalog'), articles: await this.db.getAll('articles'),
      inventories: await this.db.getAll('inventories'), counts: await this.db.getAll('counts'),
    }
  }
  markBackup() { this.lastBackup = Date.now(); this.write(this.put('meta', this.lastBackup, 'lastBackup')); this.emit() }

  async restore(raw: Backup) {
    const b = checkBackup(raw)
    const tx = this.db.transaction(['catalog', 'articles', 'inventories', 'counts', 'meta'], 'readwrite')
    for (const s of ['catalog', 'articles', 'inventories', 'counts'] as const) {
      void tx.objectStore(s).clear()
      for (const v of b[s]) void tx.objectStore(s).put(v as never)
    }
    const keep = { wcKey: this.settings.wcKey, wcSecret: this.settings.wcSecret }
    void tx.objectStore('meta').put(b.cats, 'cats')
    void tx.objectStore('meta').put(b.report, 'report')
    void tx.objectStore('meta').put(b.waiting, 'waiting')
    void tx.objectStore('meta').put({ ...b.settings, ...keep }, 'settings')
    void tx.objectStore('meta').put(b.active, 'active')
    await tx.done
    await this.load()
  }
}

/** Reads a backup field by field. A damaged file is refused here, so it can never replace good data. */
export function checkBackup(raw: unknown): Backup {
  type O = Record<string, unknown>
  const no = (): never => { throw new Error('Filen är inte en säkerhetskopia från den här appen, eller så är den skadad. Inget har ändrats.') }
  const obj = (v: unknown): O => (v && typeof v === 'object' && !Array.isArray(v) ? (v as O) : no())
  const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : no())
  const str = (v: unknown, d?: string): string => (typeof v === 'string' ? v : v === undefined && d !== undefined ? d : no())
  const int = (v: unknown): number => (Number.isSafeInteger(v) ? (v as number) : no())
  const pos = (v: unknown): number | null => (v == null ? null : int(v) >= 0 ? (v as number) : no())
  const ints = (v: unknown) => arr(v).map(int), strs = (v: unknown) => arr(v).map((x) => str(x))
  const b = obj(raw)
  if (b.app !== 'xvapes-inventering' || b.version !== 1) no()
  const snapLine = (v: unknown): SnapLine => {
    const x = obj(v)
    return { id: int(x.id), sku: str(x.sku), name: str(x.name), group: str(x.group), sub: str(x.sub, ''), lager: pos(x.lager), butik: pos(x.butik), eanPack: str(x.eanPack, ''), eanUnit: str(x.eanUnit, ''), cost: pos(x.cost) }
  }
  const invs = arr(b.inventories).map((v): Inventory => {
    const x = obj(v)
    const i: Inventory = { id: str(x.id), closing: str(x.closing), bilaga: str(x.bilaga), madeBy: str(x.madeBy), attestedBy: str(x.attestedBy), madeDate: str(x.madeDate), created: int(x.created) }
    if (x.lockedAt == null) return i
    return { ...i, lockedAt: int(x.lockedAt), snap: arr(x.snap).map(snapLine), snapExcluded: strs(x.snapExcluded) }
  })
  if (!invs.length) no()
  const set = obj(b.settings), rep = b.report == null ? null : obj(b.report)
  return {
    app: 'xvapes-inventering', version: 1, at: int(b.at),
    catalog: arr(b.catalog).map((v): CatRow => {
      const x = obj(v)
      return {
        id: int(x.id), sku: str(x.sku), name: str(x.name), group: str(x.group), sub: str(x.sub, ''), img: str(x.img, ''), price: int(x.price), inStock: !!x.inStock, link: str(x.link, ''), cats: ints(x.cats), hidden: !!x.hidden,
        ...(x.parentSku != null && { parentSku: str(x.parentSku) }), ...(x.parentId != null && { parentId: int(x.parentId) }), ...(x.gone ? { gone: true } : {}), ...(x.ean != null && { ean: str(x.ean) }), ...(x.shopQty != null && { shopQty: int(x.shopQty) }),
      }
    }),
    articles: arr(b.articles).map((v): Article => {
      const x = obj(v)
      return { id: int(x.id), cost: pos(x.cost), eanUnit: str(x.eanUnit, ''), eanPack: str(x.eanPack, ''), packSize: pos(x.packSize), include: x.include === 'in' || x.include === 'out' ? x.include : '' }
    }),
    inventories: invs,
    counts: arr(b.counts).map((v): Count => { const x = obj(v); return { inv: str(x.inv), id: int(x.id), lager: pos(x.lager), butik: pos(x.butik), at: int(x.at) } }),
    cats: arr(b.cats).map((v): Cat => { const x = obj(v); return { id: int(x.id), name: str(x.name), parent: int(x.parent), count: int(x.count) } }),
    active: str(b.active, ''),
    settings: { excluded: ints(set.excluded), sound: set.sound !== false },
    waiting: Object.fromEntries(Object.entries(b.waiting == null ? {} : obj(b.waiting)).map(([k, l]) => [k, arr(l).map((v): Waiting => { const x = obj(v); return { code: str(x.code), lager: pos(x.lager) ?? 0, butik: pos(x.butik) ?? 0 } })])),
    report: rep && { at: int(rep.at), shopTotal: int(rep.shopTotal), added: strs(rep.added), gone: strs(rep.gone), renamed: strs(rep.renamed), countedOut: strs(rep.countedOut) },
  }
}

export const store = new Store()
export function useStore() {
  const [, set] = useState(0)
  useEffect(() => store.subscribe(() => set((n) => n + 1)), [])
  return store
}
