import { findScan, gtinIn, readBurst } from '../src/lib/scancode.ts'
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { buildCatalog, decode, type ShopProduct } from '../src/lib/catalog.ts'
import { cleanEan, codeOk, eanKey, eanOk, editMoney, fmtMoney, parseMoney, parseQty } from '../src/lib/num.ts'
import { planImport } from '../src/lib/importer.ts'
import { readExtra } from '../src/lib/shop.ts'
import { checkBackup, defaultClosing, Store, totals } from '../src/lib/store.ts'
import { suggest } from '../src/lib/suggest.ts'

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

describe('rättat efter granskning', () => {
  let s: Store
  beforeEach(async () => { s = await fresh() })
  it('en streckkod kan aldrig bli ett pris, och ett tvetydigt belopp nekas', () => {
    for (const x of ['7312040017348', '96385074', '1.234', '1000000']) expect(parseMoney(x)).toBeUndefined()
    expect(parseMoney('999999,99')).toBe(99999999); expect(parseMoney('1.23')).toBe(123)
  })
  it('EAN: bara riktiga koder', () => {
    for (const c of ['7312040017072', '96385074', 'X001ABCD', '1234']) expect(codeOk(c)).toBe(true)
    for (const c of ['hej <b>', '73120400170727312040', '12', '']) expect(codeOk(c)).toBe(false)
  })
  it('egen artikel står kvar i en annan öppen inventering', async () => {
    const id = s.saveOwn({ name: 'Glas', sku: '' }), a = s.active
    s.patchArticle(id, { cost: 10000 }); s.setCount(id, 'lager', 4)
    await s.newInventory({}); s.setCount(id, 'butik', 1); await s.deleteOwn(id)
    expect(s.lines().some((l) => l.id === id)).toBe(false)
    await s.setActive(a); expect(totals(s.lines()).sum).toBe(40000)
    await s.deleteOwn(id); expect(s.rows.has(id)).toBe(false); expect(await s.db.get('articles', id)).toBeUndefined()
  })
  it('masspris går att ångra, men inte i en låst inventering, och rör inte pris som ändrats efteråt', async () => {
    const [a, b, c] = s.lines()
    s.patchArticle(a.id, { cost: 100 })
    await s.setCostMany([a.id, b.id, c.id], 500); s.patchArticle(c.id, { cost: 700 })
    s.lock(); expect(await s.undoBulk()).toBe(false); s.unlock()
    expect(await s.undoBulk()).toBe(true)
    expect([a, b, c].map((l) => s.line(l.id)!.cost)).toEqual([100, null, 700])
  })
  it('skadad säkerhetskopia nekas och rör inget', async () => {
    const [a] = s.lines(); s.setCount(a.id, 'lager', 2); s.lock(); await new Promise((r) => setTimeout(r, 30))
    const good = JSON.stringify(await s.backup()), t = new Store(); await t.open(`t${n++}`)
    await t.restore(JSON.parse(good)); expect(t.locked).toBe(true); expect(totals(t.lines()).lager).toBe(2)
    const broken: ((b: any) => void)[] = [(b) => { b.inventories[0].snap = 5 }, (b) => { b.inventories[0].snap[0].name = null }, (b) => { b.counts[0].lager = '2' }, (b) => { b.catalog[5].cats = [null] }, (b) => { b.settings.excluded = 'x' }, (b) => { b.cats[0] = 7 }]
    for (const f of broken) { const b = JSON.parse(good); f(b); await expect(t.restore(b)).rejects.toThrow('skadad') }
    expect(totals(t.lines()).lager).toBe(2)
  })
  it('EAN från butikens öppna fält fyller tomma, aldrig ifyllda eller upptagna', async () => {
    const [a, b, c] = s.lines(), next = structuredClone(seed)
    s.setEan(a.id, 'eanUnit', '4006381333931')
    for (const r of next.rows) { if (r.id === a.id) r.ean = '96385074'; if (r.id === b.id) r.ean = '4006381333931'; if (r.id === c.id) r.ean = '7312040017072' }
    await s.applyCatalog(next)
    expect([a, b, c].map((l) => s.line(l.id)!.eanUnit)).toEqual(['4006381333931', '', '7312040017072'])
  })
  it('förslag för en ny kod: syskon till närmaste kända kod', () => {
    const g = s.lines().filter((l) => l.name.startsWith('Elux Salt'))
    expect(g.length).toBeGreaterThan(5)
    expect(suggest(s, '5056598101010')).toEqual([])
    s.setEan(g[0].id, 'eanUnit', '5056598101003')
    const r = suggest(s, '5056598101010')
    expect(r.length).toBeGreaterThan(3); expect(r.slice(0, 5).every((l) => l.name.startsWith('Elux Salt'))).toBe(true); expect(r.some((l) => l.id === g[0].id)).toBe(false)
  })
  it('import: dubbla rader och egna artiklar utan art.nr', async () => {
    const [a] = s.lines(), id = s.saveOwn({ name: 'Glas, eget', sku: '' })
    const f = new File([`Produktnamn;Art.nr;Antal i lager;Inköpspris\nx;${a.sku};3;10\nx;${a.sku};4;10\nGlas, eget;;5;2,50\nSumma;;12;\nOkänd;;1;\ny;${a.sku}x;1;1.234\n`], 'p.csv')
    const p = await planImport(f, s)
    expect(p.twice).toEqual([a.sku]); expect(p.unknown).toEqual(['Okänd', `${a.sku}x`]); expect(p.values.get(id)).toEqual({ lager: 5, cost: 250 })
    await expect(planImport(new File([new Uint8Array([0x50, 0x4b, 3, 4, 9, 9])], 'x.xlsx'), s)).rejects.toThrow('skadad')
  })
})

describe('handskanner', () => {
  const keys = (parts: [string, number][]) => { let t = 0, before = ''; const out: { t: number; ch: string; before: string }[] = []; for (const [s, gap] of parts) for (const ch of s) { t += gap; out.push({ t, ch, before }); before += ch } return out }
  const text = (k: ReturnType<typeof keys>) => findScan(k).text
  it('håller isär skrivet antal och skanning', () => {
    expect(text(keys([['24', 120], ['7', 300], ['312040017348', 12]]))).toBe('7312040017348')
    expect(text(keys([['6', 100], ['7', 180], ['312040017348', 12]]))).toBe('7312040017348')
  })
  it('klarar att Bluetooth hackar mitt i en kod', () => {
    expect(text(keys([['73120', 15], ['4', 150], ['0017348', 15]]))).toBe('7312040017348')
    expect(text(keys([['73', 15], ['1', 90], ['2040', 15], ['0', 190], ['17348', 15]]))).toBe('7312040017348')
  })
  it('klarar en paus på varje plats i koden, även efter första siffran', () => {
    const C = '7340000000116'
    for (let i = 1; i < C.length; i++) for (const ms of [70, 150, 190]) {
      const k = keys([['15', 120], [C[0], 900], [C.slice(1, i), 12], [C[i], ms], [C.slice(i + 1), 12]]), f = findScan(k)
      expect([f.text, k[f.start].before, f.avg]).toEqual([C, '15', 12])
    }
  })
  it('skiljer ett antal som skrivs precis före skanningen från koden', () => {
    const E = '7340000000116', U = '036000291452', q = 'https://id.gs1.org/01/07340000000116', web = 'https://example.com/a'
    for (const [n, code] of [['10', E], ['100', E], ['20', E], ['17', U], ['10', U], ['5', E], ['12', '40170725'], ['12', q], ['12', web], ['5', web]] as const) for (const ms of [90, 150, 190]) {
      const k = keys([[n, 120], [code[0], ms], [code.slice(1), 12]]), f = findScan(k)
      expect([n, f.text, k[f.start].before]).toEqual([n, code, n])
    }
    // The figure before the last one came before the burst began.
    const k = keys([['0', 0], [U[0], 150], [U.slice(1), 12]])
    expect([findScan(k, 300).text, findScan(k, 5000).text]).toEqual([U, '0' + U])
  })
  it('tar inte snabbt skrivna siffror för en skanning', () => {
    const at = (s: string, gaps: number[]) => { let t = 0; return [...s].map((ch, i) => ({ t: (t += i ? gaps[i - 1] : 0), ch, before: s.slice(0, i) })) }
    for (const [s, g] of [['96681', [163, 38, 167, 39]], ['12500', [154, 38, 152, 37]], ['12500', [120, 45, 130, 45]]] as const) { const f = findScan(at(s, [...g])); expect(readBurst(f.text, f.avg, 'text', f.stalls)).toBe(null) }
    const f = findScan(at('96681', [12, 150, 12, 12])); expect(readBurst(f.text, f.avg, 'text', f.stalls)).toEqual({ code: '96681' })
  })
  it('hittar artikelnumret i GS1-koder och länkar', () => {
    expect(gtinIn('010731204001734817271231' + '10AB12')).toBe('7312040017348')
    expect(gtinIn('(01)07312040017348(10)AB12')).toBe('7312040017348')
    expect(gtinIn(']d20107312040017348')).toBe('7312040017348')
    expect(gtinIn('https://id.gs1.org/01/07312040017348/10/AB')).toBe('7312040017348')
    expect(gtinIn('httpsÖ--id.gs1.org-01-07312040017348')).toBe('7312040017348')
    expect(gtinIn('https://verify.example.com/01234567890123')).toBe(null)
    expect(gtinIn('7312040017348')).toBe(null)
    expect(gtinIn('01073120400173')).toBe(null)
  })
  it('skiljer streckkod, QR-kod och en person som skriver', () => {
    expect(readBurst('7312040017348', 20, 'text')).toEqual({ code: '7312040017348' })
    expect(readBurst('7312040017348', 55, 'number')).toEqual({ code: '7312040017348' })
    expect(readBurst('123456', 12, 'number')).toEqual({ code: '123456' })
    expect(readBurst('54321', 40, 'number')).toEqual({ code: '54321' })
    expect(readBurst('1234567890', 12, 'number')).toEqual({ code: '1234567890' })
    expect(readBurst('12345', 12, 'none')).toEqual({ code: '12345' })
    expect(readBurst('0104006381333931172712311012AB', 12, 'none')).toEqual({ code: '4006381333931' })
    expect(readBurst('https://verify.example.com/8412345678', 15, 'text')).toBe('other')
    expect(readBurst('12345678901234567890', 15, 'number')).toBe('other')
    for (const [t, ms] of [['blueberry', 45], ['Andersson', 40], ['elux salt', 45], ['1234', 10], ['12500', 60], ['7312040017348', 110]] as const) expect(readBurst(t, ms, 'text')).toBe(null)
  })
})
