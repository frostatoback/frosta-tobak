import { eanKey, fold } from './num.ts'
import type { Store } from './store.ts'
import type { Line } from './types.ts'

const words = (s: string) => new Set(fold(s).split(/[^a-z0-9]+/).filter((w) => w.length > 1))
const pad = (s: string) => eanKey(s).padStart(14, '0')

/**
 * Likely articles for an unknown code, so that linking is one tap. A maker's codes start with the same digits, and
 * shelves are counted product by product, so the best guess is a sibling of the nearest known code or of what was
 * counted last, among those that have no EAN yet.
 */
export function suggest(s: Store, code: string, lastId?: number, max = 12): Line[] {
  let base: Line | undefined, best = 0, gap = Infinity
  const c = pad(code)
  if (/^\d{14}$/.test(c)) for (const a of s.arts.values()) for (const e of [a.eanUnit, a.eanPack]) {
    if (!e) continue
    const k = pad(e)
    // Compare from the first digit that means something; the check digit does not count.
    let n = 0
    while (n < 13 && k[n] === c[n]) n++
    if (n < 8) continue
    const d = Math.abs(Number(k) - Number(c))
    if (n < best || (n === best && d >= gap)) continue
    const l = s.line(a.id)
    if (l) { base = l; best = n; gap = d }
  }
  base ??= lastId ? s.line(lastId) : undefined
  if (!base) return []
  const b = base, w = words(b.name), lines = s.lines(), at = lines.findIndex((l) => l.id === b.id)
  return lines.map((l, i) => ({ l, i })).filter(({ l }) => l.id !== b.id && !l.eanUnit && l.group === b.group && l.sub === b.sub)
    .map(({ l, i }) => { const x = words(l.name); let same = 0; for (const y of x) if (w.has(y)) same++; return { l, score: same / (w.size + x.size - same), d: Math.abs(i - at) } })
    .sort((x, y) => y.score - x.score || x.d - y.d).slice(0, max).map((x) => x.l)
}
