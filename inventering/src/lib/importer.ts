import { cleanEan, codeOk, eanKey, parseMoney, parseQty } from './num.ts'
import type { Store } from './store.ts'

export type Field = 'cost' | 'eanUnit' | 'eanPack' | 'packSize' | 'lager' | 'butik'
export const FIELD_LABEL: Record<Field, string> = { cost: 'Inköpspris', eanUnit: 'EAN st', eanPack: 'EAN paket', packSize: 'Antal i paket', lager: 'Antal i lager', butik: 'Antal i butiken' }
type Head = Field | 'sku' | 'name'
const NAMES: Record<Head, string[]> = {
  name: ['produktnamn', 'artikelnamn', 'benamning', 'namn', 'produkt'],
  sku: ['artnr', 'artikelnr', 'artikelnummer', 'artikel', 'sku', 'artno'],
  cost: ['inkopspris', 'inkopsprisexklmoms', 'inpris', 'inkop', 'kostpris', 'nettopris', 'cost', 'purchaseprice'],
  eanUnit: ['eanst', 'ean', 'eanstyck', 'eanforst', 'eanforstyck', 'gtin', 'streckkod', 'barcode', 'eankod'],
  eanPack: ['eanpaket', 'eanforpaket', 'eankartong', 'eanfrp', 'eanforpackning'],
  packSize: ['stperpaket', 'antalipaket', 'antalperpaket', 'forpackningsstorlek'],
  lager: ['antalilager', 'lager', 'antallager'],
  butik: ['antalibutiken', 'antalibutik', 'butik', 'antalbutik'],
}
const norm = (v: unknown) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '')
type Cellv = string | number | null

function parseCsv(text: string): Cellv[][] {
  const line = text.split(/\r?\n/, 8).join('\n')
  const sep = [';', '\t', ','].sort((a, b) => line.split(b).length - line.split(a).length)[0]
  const rows: string[][] = [[]]
  let cur = '', quoted = false
  const end = () => { rows[rows.length - 1].push(cur); cur = '' }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) { if (c !== '"') cur += c; else if (text[i + 1] === '"') { cur += '"'; i++ } else quoted = false }
    else if (c === '"' && !cur) quoted = true
    else if (c === sep) end()
    else if (c === '\n') { end(); rows.push([]) }
    else if (c !== '\r') cur += c
  }
  end()
  return rows
}

async function readRows(file: File): Promise<Cellv[][]> {
  const buf = await file.arrayBuffer(), b = new Uint8Array(buf)
  if (b[0] === 0x50 && b[1] === 0x4b) {
    const { default: ExcelJS } = await import('exceljs')
    const wb = new ExcelJS.Workbook()
    try { await wb.xlsx.load(buf) } catch { throw new Error('Filen är skadad eller inte en riktig Excel-fil. Öppna den i Excel, spara den som .xlsx och försök igen.') }
    const out: Cellv[][] = []
    wb.worksheets[0]?.eachRow({ includeEmpty: true }, (r, n) => {
      const row: Cellv[] = []
      r.eachCell({ includeEmpty: true }, (c, i) => {
        const raw = c.value as unknown
        const v = raw && typeof raw === 'object' && 'result' in raw ? (raw as { result: unknown }).result : raw
        row[i - 1] = typeof v === 'number' ? v : v == null ? null : typeof v === 'object' ? c.text : String(v)
      })
      out[n - 1] = row
    })
    return Array.from(out, (r) => r ?? [])
  }
  if (b[0] === 0xd0 && b[1] === 0xcf) throw new Error('Det här är en äldre Excel-fil (.xls). Spara den som .xlsx eller CSV och försök igen.')
  let text = new TextDecoder('utf-8').decode(buf)
  if (text.includes('\ufffd')) text = new TextDecoder('windows-1252').decode(buf)
  return parseCsv(text.replace(/^\ufeff/, ''))
}

export interface ImportPlan {
  fields: Field[]
  matched: number
  unknown: string[]
  bad: string[]
  /** Articles on several rows with different values. */
  twice: string[]
  /** Per field: number of values, and how many of them replace something already filled in. */
  stats: Record<string, { set: number; replace: number }>
  values: Map<number, Partial<Record<Field, number | string>>>
}

export async function planImport(file: File, s: Store): Promise<ImportPlan> {
  if (file.size > 25e6) throw new Error('Filen är större än 25 MB.')
  const rows = await readRows(file)
  let head = -1
  const cols: Partial<Record<Head, number>> = {}
  for (let i = 0; i < Math.min(rows.length, 40) && head < 0; i++) {
    const keys = rows[i].map(norm)
    const at = (f: Head) => { for (const n of NAMES[f]) { const k = keys.indexOf(n); if (k >= 0) return k } return -1 }
    if (at('sku') < 0 && at('eanUnit') < 0) continue
    const found = (Object.keys(NAMES) as Head[]).filter((f) => at(f) >= 0)
    if (found.filter((f) => f !== 'name').length < 2) continue
    head = i
    for (const f of found) cols[f] = at(f)
  }
  if (head < 0) throw new Error('Hittar inga rubriker. Filen behöver en rad med Art.nr och minst en av Inköpspris, EAN st, EAN paket, Antal i lager eller Antal i butiken.')
  const own = new Map([...s.rows.values()].filter((r) => r.id < 0 && !r.sku).map((r) => [r.name.trim().toLowerCase(), r.id]))
  const bySku = new Map([...s.rows.values()].filter((r) => r.sku).map((r) => [r.sku, r.id]))
  const eans = new Map<string, number>()
  for (const a of s.arts.values()) for (const e of [a.eanUnit, a.eanPack]) if (e) eans.set(eanKey(e), a.id)
  const plan: ImportPlan = { fields: (Object.keys(FIELD_LABEL) as Field[]).filter((f) => cols[f] != null), matched: 0, unknown: [], bad: [], twice: [], stats: {}, values: new Map() }
  const useSku = cols.sku != null
  if (!useSku) plan.fields = plan.fields.filter((f) => f !== 'eanUnit')
  for (const f of plan.fields) plan.stats[f] = { set: 0, replace: 0 }
  for (let i = head + 1; i < rows.length; i++) {
    const r = rows[i], get = (f: Head) => (cols[f] == null ? '' : String(r[cols[f]!] ?? '').trim())
    let key = useSku ? get('sku') : cleanEan(get('eanUnit')), id = key ? (useSku ? bySku.get(key) : eans.get(eanKey(key))) : undefined
    if (!key && useSku) {
      // Own articles may lack Art.nr. They are recognised by name.
      key = get('name')
      if (!key || key === 'Summa' || !plan.fields.some((f) => get(f))) continue
      id = own.get(key.toLowerCase())
    }
    if (!key) continue
    if (id == null) { plan.unknown.push(key); continue }
    const seen = plan.values.get(id), v: Partial<Record<Field, number | string>> = seen ?? {}
    for (const f of plan.fields) {
      const raw = r[cols[f]!], txt = get(f)
      if (!txt) continue
      let val: number | string | null | undefined
      if (f === 'cost') val = typeof raw === 'number' ? (raw >= 0 && raw < 1e6 ? Math.round(raw * 100) : undefined) : parseMoney(txt)
      else if (f === 'eanUnit' || f === 'eanPack') {
        const c = cleanEan(txt), owner = eans.get(eanKey(c))
        val = codeOk(c) && (owner == null || owner === id) ? c : undefined
        if (val) eans.set(eanKey(c), id)
      } else val = parseQty(txt)
      if (val == null) { plan.bad.push(`${key}: ${FIELD_LABEL[f]} "${txt.slice(0, 24)}"`); continue }
      if (seen && v[f] != null && v[f] !== val && !plan.twice.includes(key)) plan.twice.push(key)
      v[f] = val
    }
    plan.values.set(id, v)
  }
  for (const [id, v] of plan.values) {
    const a = s.article(id), c = s.counts.get(id)
    const now: Record<Field, unknown> = { cost: a.cost, eanUnit: a.eanUnit || null, eanPack: a.eanPack || null, packSize: a.packSize, lager: c?.lager ?? null, butik: c?.butik ?? null }
    let any = false
    for (const f of plan.fields) if (v[f] != null) {
      any = true
      if (now[f] === v[f]) delete v[f]
      else { plan.stats[f].set++; if (now[f] != null) plan.stats[f].replace++ }
    }
    if (any) plan.matched++
  }
  return plan
}

export async function runImport(plan: ImportPlan, fields: Set<Field>, replace: boolean, s: Store) {
  const list: Parameters<Store['patchMany']>[0] = []
  let n = 0
  for (const [id, v] of plan.values) {
    const a = s.article(id), c = s.counts.get(id)
    const art: Record<string, unknown> = {}, count: Record<string, unknown> = {}
    for (const f of plan.fields) {
      if (!fields.has(f) || v[f] == null) continue
      const isCount = f === 'lager' || f === 'butik'
      const old = isCount ? c?.[f] : a[f]
      if (!replace && old != null && old !== '') continue
      ;(isCount ? count : art)[f] = v[f]
      n++
    }
    if (Object.keys(art).length || Object.keys(count).length) list.push({ id, art: Object.keys(art).length ? art : undefined, count: Object.keys(count).length ? count : undefined })
  }
  await s.patchMany(list)
  return { articles: list.length, values: n }
}
