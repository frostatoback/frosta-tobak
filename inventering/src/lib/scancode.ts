import { codeOk, eanOk, looksLikeEan } from './num.ts'

/** One key from a scanner: when it came, the character, and what the field held just before it. */
export interface Key { t: number; ch: string; before: string }

/** Pace between two keys from a scanner, in ms, and how long a Bluetooth scanner may stall in the middle of a code. */
export const PACE = 60
export const STALL = 200

/** How soon after another key a figure is taken to belong to the same number, typed by a person. */
const SOON = 700

/**
 * Where the scan begins among the last keys, its pace, and how many times it stalled. `since` is how long before the
 * first key another one came.
 *
 * A scanner may stall for a moment anywhere in a code, also right after its first figure, and a person may type a
 * quantity just before the scan. So the check digit decides: the longest text that makes a valid number is the scan,
 * except when its first figures came one by one and what follows them is valid as well ("10" and then an EAN also
 * holds a valid "0" + EAN). Without a check digit, everything that came without a longer pause belongs together,
 * except figures that came one by one after another key, or before a code that starts with something else.
 */
export function findScan(keys: Key[], since = Infinity): { start: number; text: string; avg: number; stalls: number } {
  const from = (start: number) => {
    const gaps = keys.slice(start + 1).map((k, n) => k.t - keys[start + n].t), quick = gaps.filter((g) => g <= PACE)
    return { start, text: keys.slice(start).map((k) => k.ch).join(''), avg: quick.length ? quick.reduce((a, b) => a + b, 0) / quick.length : Infinity, stalls: gaps.length - quick.length }
  }
  const starts: number[] = []
  let i = keys.length - 1, stalls = 0
  for (; i > 0; i--) {
    const gap = keys[i].t - keys[i - 1].t
    if (gap <= PACE) continue
    starts.unshift(i)
    if (gap > STALL || ++stalls > 2) break
  }
  if (!i) starts.unshift(0)
  /** Whether the keys from a up to b were typed one by one by a person, and the scan begins at b. */
  const typed = (a: number, b: number) => {
    for (let n = a; n < b; n++) if (!/\d/.test(keys[n].ch) || !starts.includes(n + 1)) return false
    return b - a > 1 || !/\d/.test(keys[b].ch) || (a ? keys[a].t - keys[a - 1].t : since) <= SOON
  }
  const good = starts.filter((n) => valid(from(n).text))
  let at = good[0] ?? starts[0]
  if (good.length) for (const n of good) { if (n > at && (typed(at, n) || (n === at + 1 && from(at).text.length === 14 && keys[at].ch === '0'))) at = n }
  else {
    let n = at
    while (n < keys.length - 1 && /\d/.test(keys[n].ch) && starts.includes(n + 1)) n++
    if (n > at && typed(at, n)) at = n
  }
  return from(at)
}
const valid = (t: string) => eanOk(t.trim()) || !!gtinIn(t)

/**
 * The article number inside what a 2D scanner may read on the same box: GS1 DataMatrix, GS1-128 or a GS1 web link.
 * The characters around it can differ with the tablet's keyboard language, so only the figures are trusted.
 */
export function gtinIn(raw: string): string | null {
  const s = raw.replace(/^\]\w\d/, '').trim()
  const m = /^\W?01\W?(\d{14})/.exec(s) ?? /\W01\W(\d{8}|\d{12,14})(?!\d)/.exec(s)
  if (!m || s === m[1] || !eanOk(m[1])) return null
  // Only a full element string: "01" + 14 figures. A plain 14-figure code that happens to start with 01 is itself.
  return s.replace(/\D/g, '').length < 16 && !/\W01\W/.test(s) ? null : m[1].replace(/^0+(?=\d{12,}$|\d{8}$)/, '')
}

export type Read = { code: string } | 'other' | null
/**
 * What a burst of keys is: a code to count, something else from a scanner (a QR code with a web address, for instance),
 * or null when a person may have typed it. `field` is where the keys went. Nobody types a quantity of five figures at
 * 50 ms a key, and keys that arrive that quickly outside a field can only come from a scanner. Two quick pairs with
 * pauses between them are two thumbs, not a scanner, so a short code without a check digit may stall only once.
 */
export function readBurst(text: string, avg: number, field: 'none' | 'text' | 'number', stalls = 0): Read {
  const t = text.trim(), n = t.length, digits = /^\d+$/.test(t)
  const g = avg <= PACE + 10 ? gtinIn(text) : null
  if (g) return { code: g }
  if (digits && looksLikeEan(t) && avg <= PACE + 10) return { code: t }
  const least = field === 'none' ? 4 : 5
  if (n < least || avg > (digits || n >= 16 ? 50 : 30) || (n < 16 && stalls > 1)) return null
  if (codeOk(t) && /\d/.test(t)) return { code: t }
  return field === 'none' || n >= 8 ? 'other' : null
}
