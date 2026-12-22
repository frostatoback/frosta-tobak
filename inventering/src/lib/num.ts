/** Parses a Swedish amount ("1 234,50", "89", "12.5") to öre. null = empty, undefined = not a valid amount. */
export function parseMoney(s: string): number | null | undefined {
  const t = s.replace(/[\s\u00a0\u202f]|kr|sek/gi, '')
  if (!t) return null
  // "1.234" may mean 1234 or 1,234 kr, so it has to be written in a clear way.
  if (/^\d{1,3}\.\d{3}$/.test(t)) return undefined
  // "1.234,50" uses the dot as thousands separator; a lone dot is a decimal point.
  const n = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t
  // At most six digits: a scanned EAN (8 digits or more) can never pass as a price.
  if (!/^\d{1,6}(\.\d{0,4})?$/.test(n) && !/^\.\d{1,4}$/.test(n)) return undefined
  return Math.round(Number(n) * 100 + 1e-7)
}

export function parseQty(s: string): number | null | undefined {
  const t = s.replace(/[\s\u00a0\u202f]/g, '')
  if (!t) return null
  return /^\d{1,6}$/.test(t) ? Number(t) : undefined
}

const kr = new Intl.NumberFormat('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const int = new Intl.NumberFormat('sv-SE')
export const fmtMoney = (ore: number) => kr.format(ore / 100)
export const fmtInt = (n: number) => int.format(n)
/** For input fields: no thousands separator, comma as decimal sign. */
export const editMoney = (ore: number | null) =>
  ore == null ? '' : ore % 100 ? (ore / 100).toFixed(2).replace('.', ',') : String(ore / 100)

export const cleanEan = (s: string) => s.replace(/[\s-]/g, '')
/** Same goods, same key: scanners report UPC-A with or without the leading zero. */
export const eanKey = (s: string) => cleanEan(s).replace(/^0+/, '').toUpperCase()
/** Codes that can be saved on an article: EAN/UPC/ITF, or a short code of the supplier's own. */
export const codeOk = (s: string) => { const c = cleanEan(s); return /^\d+$/.test(c) ? c.length >= 4 && c.length <= 14 : /^[0-9A-Za-z]{4,20}$/.test(c) }
export const looksLikeEan = (s: string) => /^\d{8}$|^\d{12,14}$/.test(cleanEan(s))
export function eanOk(s: string): boolean {
  const d = cleanEan(s)
  if (!/^(\d{8}|\d{12,14})$/.test(d)) return false
  let sum = 0
  for (let i = d.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(d[i]) * w
  return (10 - (sum % 10)) % 10 === Number(d[d.length - 1])
}

export const isoDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export const fold = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')

/** "1 räknad artikel saknar" / "3 räknade artiklar saknar" */
export const missingCost = (n: number) => `${n === 1 ? '1 räknad artikel' : `${fmtInt(n)} räknade artiklar`} saknar inköpspris`

/** pl(1, 'ny artikel', 'nya artiklar') = "1 ny artikel" */
export const pl = (n: number, one: string, many: string) => `${fmtInt(n)} ${n === 1 ? one : many}`
