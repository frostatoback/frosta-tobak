import { codeOk, eanOk, looksLikeEan } from './num.ts'

/** One key from a scanner: when it came, the character, and what the field held just before it. */
export interface Key { t: number; ch: string; before: string }

/** Pace between two keys from a scanner, in ms, and how long a Bluetooth scanner may stall in the middle of a code. */
export const PACE = 60
export const STALL = 200

/**
 * Where the scan begins among the last keys. A quantity typed just before the scan is left out: it was typed at a
 * person's pace, while a stall inside a scan has quick keys on both sides.
 */
export function scanStart(keys: Key[]): number {
  let i = keys.length - 1, stalls = 0
  while (i > 0) {
    const gap = keys[i].t - keys[i - 1].t
    if (gap > PACE && (gap > STALL || ++stalls > 2 || i < 2 || keys[i - 1].t - keys[i - 2].t > PACE)) break
    i--
  }
  return i
}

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
 * 50 ms a key, and keys that arrive that quickly outside a field can only come from a scanner.
 */
export function readBurst(text: string, avg: number, field: 'none' | 'text' | 'number'): Read {
  const t = text.trim(), n = t.length, digits = /^\d+$/.test(t)
  const g = avg <= PACE + 10 ? gtinIn(text) : null
  if (g) return { code: g }
  if (digits && looksLikeEan(t) && avg <= PACE + 10) return { code: t }
  const least = field === 'none' ? 4 : 5
  if (n < least || avg > (digits || n >= 16 ? 50 : 30)) return null
  if (codeOk(t) && /\d/.test(t)) return { code: t }
  return field === 'none' || n >= 8 ? 'other' : null
}
