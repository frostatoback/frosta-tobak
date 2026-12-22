import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { buildCatalog, decode, type ShopProduct } from '../src/lib/catalog.ts'
import { cleanEan, eanKey, eanOk, editMoney, fmtMoney, parseMoney, parseQty } from '../src/lib/num.ts'
import { readExtra } from '../src/lib/shop.ts'
import { checkBackup, defaultClosing, Store, totals } from '../src/lib/store.ts'

const seed = JSON.parse(readFileSync(new URL('../public/catalog-seed.json', import.meta.url), 'utf8'))
let n = 0
async function fresh() {
  const s = new Store()
  await s.open(`t${n++}`)
  await s.applyCatalog(structuredClone(seed), { seed: true })
  return s
}

describe('belopp och antal', () => {
  it.each([['89', 8900], ['12,50', 1250], ['12.5', 1250], ['1 234,50', 123450], ['1.234,50', 123450], ['0,1', 10], ['89 kr', 8900], ['', null], ['0', 0]])('%s', (s, v) => expect(parseMoney(s as string)).toBe(v))
  it.each(['abc', '-5', '1,2,3', '12,,5', '1e5'])('nekar %s', (s) => expect(parseMoney(s)).toBeUndefined())
  it('antal', () => {
    expect(parseQty('12')).toBe(12); expect(parseQty('')).toBeNull(); expect(parseQty('0')).toBe(0)
    for (const s of ['-1', '1,5', 'x', '7312040017072']) expect(parseQty(s)).toBeUndefined()
  })
  it('visning', () => { expect(fmtMoney(123450).replace(/\s/g, ' ')).toBe('1 234,50'); expect(editMoney(1250)).toBe('12,50'); expect(editMoney(8900)).toBe('89') })
})

describe('EAN', () => {
  it('kontrollsiffra', () => {
    for (const c of ['7312040017072', '4006381333931', '96385074', '036000291452']) expect(eanOk(c)).toBe(true)
    for (const c of ['7312040017073', '123', 'abc']) expect(eanOk(c)).toBe(false)
  })
  it('UPC-A med och utan nolla är samma vara', () => { expect(eanKey('036000291452')).toBe(eanKey('0036000291452')); expect(cleanEan(' 73-12 ')).toBe('7312') })
})

describe('katalog', () => {
  const cat = (id: number, name: string, parent = 0, count = 1) => ({ id, name, parent, count })
  const P = (o: Partial<ShopProduct>): ShopProduct => ({ id: 1, name: 'A', sku: '1', type: 'simple', permalink: '', prices: { price: '8900', currency_minor_unit: 2 }, categories: [], images: [], is_in_stock: true, ...o })
  it('avkodar namn', () => expect(decode('A &#8211; B &amp; C&nbsp;<b>D</b>')).toBe('A – B & C D'))
  it('kampanjkategorier blir aldrig grupp och varianter ersätter samlingsprodukten', () => {
    const cats = [cat(1, 'K &#8211; 89', 0, 500), cat(2, 'Pod System'), cat(3, 'Frunk', 2), cat(4, '5 pack – 199')]
    const r = buildCatalog([P({ id: 10, name: 'Pod', sku: '10', type: 'variable', categories: [{ id: 1, name: '' }, { id: 3, name: '' }, { id: 4, name: '' }] })],
      [P({ id: 11, sku: '11', parent: 10, type: 'variation', variation: 'Nikotinstyrka: 10 mg, Smak: Blue Razz' })], cats, new Set([10]))
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0]).toMatchObject({ sku: '11', name: 'Pod – 10 mg, Blue Razz', group: 'Pod System', sub: 'Frunk', hidden: true, parentSku: '10', cats: [1, 3, 2, 4] })
  })
  it('samlingsprodukt utan läsbara varianter tappas inte bort', () => {
    const r = buildCatalog([P({ type: 'variable' })], [], [], new Set())
    expect(r.rows).toHaveLength(1); expect(r.orphans).toEqual(['1'])
  })
})

describe('listan mot den riktiga katalogen', () => {
  let s: Store
  beforeEach(async () => { s = await fresh() })
  it('rätt urval, varje art.nr en gång', () => {
    const lines = s.lines(), why: Record<string, number> = {}
    for (const x of s.excludedRows()) why[x.why] = (why[x.why] ?? 0) + 1
    // The 6 start packs are collection products with 120 variants in total.
    expect(why).toEqual({ Outlet: 231, 'Mix Pack': 86, 'Start Paket': 120, 'Dold dubblett': 310 })
    expect(lines.length + s.excludedRows().length).toBe(seed.rows.length)
    expect(new Set(lines.map((l) => l.sku)).size).toBe(lines.length)
    expect(lines.length).toBe(2556)
    expect(lines.some((l) => [3753, 3695, 2396].some((c) => l.row!.cats.includes(c)))).toBe(false)
    expect(lines.every((l) => l.name && l.sku && l.group)).toBe(true)
  })
  it('summan räknas i hela ören och varnar för saknat pris', () => {
    const [a, b, c] = s.lines()
    s.patchArticle(a.id, { cost: 3333 }); s.setCount(a.id, 'lager', 3); s.setCount(a.id, 'butik', 4)
    s.setCount(b.id, 'lager', 5); s.setCount(c.id, 'butik', 0)
    expect(totals(s.lines())).toMatchObject({ counted: 3, lager: 8, butik: 4, sum: 23331, noCost: 1 })
  })
  it('synk behåller inmatat, märker borttagna och varnar när en räknad vara flyttas till Outlet', async () => {
    const [a, b, c] = s.lines()
    s.setCount(a.id, 'lager', 7); s.patchArticle(a.id, { cost: 100 }); s.setCount(b.id, 'butik', 2)
    const next = structuredClone(seed)
    next.rows = next.rows.filter((r: { id: number }) => r.id !== a.id && r.id !== c.id)
    next.rows.find((r: { id: number }) => r.id === b.id).cats.push(3753)
    next.rows.push({ ...structuredClone(c.row), id: 9e6, sku: '99999', name: 'Ny vara' })
    const rep = await s.applyCatalog(next)
    expect(rep.added).toEqual(['99999  Ny vara']); expect(rep.gone).toHaveLength(2)
    expect(rep.countedOut[0]).toContain('Outlet')
    expect(s.line(a.id)).toMatchObject({ lager: 7, cost: 100 })
    expect(s.lines().some((l) => l.id === a.id)).toBe(true); expect(s.lines().some((l) => l.id === c.id)).toBe(false)
  })
  it('EAN kan bara höra till en artikel', () => {
    const [a, b] = s.lines()
    expect(s.setEan(a.id, 'eanUnit', '0036000291452')).toBeNull()
    expect(s.setEan(b.id, 'eanPack', '036000291452')?.id).toBe(a.id)
    expect(s.setEan(a.id, 'eanPack', '036000291452')?.id).toBe(a.id)
    expect(s.findEan('036000291452')).toEqual({ id: a.id, pack: false })
  })
  it('allt finns kvar efter omstart, låst lista är fryst', async () => {
    const [a] = s.lines()
    s.patchArticle(a.id, { cost: 500 }); s.setCount(a.id, 'lager', 2); s.lock()
    s.setCount(a.id, 'lager', 99); s.patchArticle(a.id, { cost: 1 })
    await new Promise((r) => setTimeout(r, 50))
    const again = new Store(); await again.open(s.db.name)
    expect(again.locked).toBe(true); expect(totals(again.lines()).sum).toBe(1000)
    await again.newInventory({ closing: '2027-12-31' })
    expect(totals(again.lines()).counted).toBe(0); expect(again.line(a.id)!.cost).toBe(500)
  })
  it('säkerhetskopia går runt och innehåller aldrig API-nyckeln', async () => {
    const [a] = s.lines()
    s.patchSettings({ wcKey: 'ck_hemlig', wcSecret: 'cs_hemlig' }); s.setCount(a.id, 'butik', 3)
    await new Promise((r) => setTimeout(r, 50))
    const txt = JSON.stringify(await s.backup())
    expect(txt).not.toContain('hemlig')
    const t = new Store(); await t.open(`t${n++}`); await t.restore(JSON.parse(txt))
    expect(t.line(a.id)!.butik).toBe(3); expect(t.lines().length).toBe(2556)
    for (const bad of [null, {}, { app: 'xvapes-inventering', version: 1 }, { ...JSON.parse(txt), inventories: [] }]) expect(() => checkBackup(bad)).toThrow()
  })
  it('privata uppgifter från butiken fyller bara tomma fält', async () => {
    const [a, b] = s.lines()
    s.patchArticle(a.id, { cost: 777 })
    const got = await s.applyExtras([{ id: a.id, cost: 1, ean: '4006381333931', qty: 4 }, { id: b.id, cost: 250, ean: '4006381333931', qty: null }])
    expect(got).toEqual({ cost: 1, ean: 1, qty: 1 })
    expect(s.line(a.id)).toMatchObject({ cost: 777, eanUnit: '4006381333931' }); expect(s.line(b.id)).toMatchObject({ cost: 250, eanUnit: '' })
  })
})

it('läser inköpspris och EAN ur WooCommerce-svar', () => {
  expect(readExtra({ id: 1, type: 'simple', manage_stock: true, stock_quantity: 5, global_unique_id: '4006381333931', cost_of_goods_sold: { total_value: 32.5 } })).toEqual({ id: 1, cost: 3250, ean: '4006381333931', qty: 5 })
  expect(readExtra({ id: 2, type: 'simple', manage_stock: false, stock_quantity: null, meta_data: [{ key: '_wc_cog_cost', value: '12,40' }, { key: '_ean', value: '96385074' }] })).toEqual({ id: 2, cost: 1240, ean: '96385074', qty: null })
  expect(readExtra({ id: 3, type: 'simple' })).toEqual({ id: 3, cost: null, ean: '', qty: null })
})
it('föreslår rätt bokslutsdatum', () => { expect(defaultClosing(new Date(2026, 11, 22))).toBe('2026-12-31'); expect(defaultClosing(new Date(2027, 0, 8))).toBe('2026-12-31') })
