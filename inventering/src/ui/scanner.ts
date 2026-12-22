import { useEffect, useRef } from 'preact/hooks'
import { codeOk, looksLikeEan } from '../lib/num.ts'

/**
 * Handheld scanners act as keyboards. They are recognised by pace: no person types eight characters with less than
 * GAP ms between them. A scan is never left in the field that happened to have focus. The field gets back what it held
 * before, so a quantity typed just before the scan stays, and the code goes to whatever is on top in the app.
 */
const GAP = 60
const listeners: ((code: string) => void)[] = []

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
interface Burst { el: Field | null; before: string; from: number | null; to: number | null; keys: string; last: number; first: number; ime: boolean }
let burst: Burst | null = null
let timer = 0

const fieldOf = (t: EventTarget | null): Field | null =>
  t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !/^(radio|checkbox|button|file)$/.test(t.type)) ? t : null
const isCell = (el: Field | null, ean: boolean) => !!el?.classList.contains('cell') && !!el.dataset.c && /^ean/.test(el.dataset.c) === ean

function begin(el: Field | null, now: number): Burst {
  const text = el instanceof HTMLSelectElement ? null : el
  return { el, before: el?.value ?? '', from: text?.selectionStart ?? null, to: text?.selectionEnd ?? null, keys: '', last: now, first: now, ime: false }
}
/** What was typed since the burst began. Some tablets hide the keys from the page, so then it is read from the field. */
function typed(b: Burst): string {
  if (!b.ime) return b.keys
  if (!b.el || b.from == null || b.to == null) return ''
  return b.el.value.slice(b.from, b.el.value.length - (b.before.length - b.to))
}
function isScan(b: Burst, ended: boolean): string {
  const c = typed(b)
  if (!codeOk(c) || (b.last - b.first) / Math.max(1, c.length - 1) > GAP) return ''
  if (looksLikeEan(c)) return c
  if (b.ime || !ended) return ''
  // Shorter codes only count when they end with Enter or Tab, and never in a field meant for numbers.
  return c.length >= (isCell(b.el, false) ? 8 : 6) ? c : ''
}
function giveBack(b: Burst) {
  const el = b.el
  if (!el?.isConnected) return
  if (el.value !== b.before) el.value = b.before
  el.dispatchEvent(new Event('input', { bubbles: true }))
  if (el instanceof HTMLSelectElement) el.dispatchEvent(new Event('change', { bubbles: true }))
  el.blur()
}
function finish(e?: KeyboardEvent): boolean {
  const b = burst, code = b && isScan(b, !!e)
  clearTimeout(timer)
  burst = null
  if (!b || !code || !listeners.length) return false
  // An empty EAN field is the one place where a scan belongs. Then go on to the next row, whatever the scanner ends with.
  if (isCell(b.el, true) && !b.before) {
    if (e?.key !== 'Tab') return false
    e.preventDefault()
    e.stopImmediatePropagation()
    b.el!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    return true
  }
  e?.preventDefault()
  e?.stopImmediatePropagation()
  giveBack(b)
  listeners[listeners.length - 1](code)
  return true
}
const again = () => { clearTimeout(timer); timer = window.setTimeout(() => finish(), 140) }

function onKey(e: KeyboardEvent) {
  const now = e.timeStamp
  // Only real keys: the Enter made in finish() must reach the field.
  if (!e.isTrusted || e.key === 'Shift') return
  if (e.key === 'Enter' || e.key === 'Tab') { if (burst && now - burst.last < 140) finish(e); else burst = null; return }
  if (e.ctrlKey || e.metaKey || e.altKey) { burst = null; return }
  const hidden = e.key === 'Unidentified' || e.key === 'Process' || e.keyCode === 229
  if (!hidden && !/^[0-9A-Za-z-]$/.test(e.key)) { burst = null; return }
  const el = fieldOf(e.target)
  if (!burst || burst.el !== el || now - burst.last > (el ? GAP : 120)) burst = begin(el, now)
  if (hidden) burst.ime = true
  else burst.keys += e.key
  burst.last = now
  again()
}
function onInput(e: Event) {
  if (!e.isTrusted || !burst?.ime) return
  if (/Paste|Drop|Replacement/.test((e as InputEvent).inputType ?? '')) { burst = null; return }
  burst.last = e.timeStamp
  again()
}
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('input', onInput, true)
}

/** Only the part of the app that is on top gets the code. */
export function useHandScanner(onCode: (c: string) => void) {
  const fn = useRef(onCode)
  fn.current = onCode
  useEffect(() => {
    const me = (c: string) => fn.current(c)
    listeners.push(me)
    return () => { listeners.splice(listeners.indexOf(me), 1) }
  }, [])
}
