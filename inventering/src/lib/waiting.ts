/** Scanned codes that nobody has linked to an article yet. Kept per inventory, so no scan is ever lost silently. */
export interface Waiting { code: string; n: number; place: 'lager' | 'butik' }
const key = (inv: string) => `xv-wait-${inv}`

export function getWaiting(inv: string): Waiting[] {
  try {
    const l = JSON.parse(localStorage.getItem(key(inv)) ?? '[]') as Waiting[]
    return Array.isArray(l) ? l.filter((x) => typeof x?.code === 'string' && x.n > 0) : []
  } catch { return [] }
}
export function setWaiting(inv: string, l: Waiting[]) {
  if (l.length) localStorage.setItem(key(inv), JSON.stringify(l))
  else localStorage.removeItem(key(inv))
}
