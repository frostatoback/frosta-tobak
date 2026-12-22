import { useEffect, useRef } from 'preact/hooks'
import { type Key, readBurst, scanStart, STALL } from '../lib/scancode.ts'
import { beep, toast } from './kit.tsx'

/**
 * Handheld scanners act as keyboards and are recognised by pace. A scan is never left in the field that happened to
 * have focus: the field gets back what it held before, so a quantity typed just before the scan stays, and the code
 * goes to whatever is on top in the app.
 */
const listeners: ((code: string) => void)[] = []

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
interface Burst { el: Field | null; from: number | null; to: number | null; keys: Key[]; last: number; ime: boolean }
let burst: Burst | null = null
let timer = 0
/** Until when a late Enter or Tab still belongs to a scan that has been taken care of. */
let mute = 0

const fieldOf = (t: EventTarget | null): Field | null =>
  t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !/^(radio|checkbox|button|file)$/.test(t.type)) ? t : null
const isCell = (el: Field | null, ean: boolean) => !!el?.classList.contains('cell') && !!el.dataset.c && /^ean/.test(el.dataset.c) === ean

function begin(el: Field | null, now: number): Burst {
  const text = el instanceof HTMLSelectElement || el?.type === 'date' ? null : el
  return { el, from: text?.selectionStart ?? null, to: text?.selectionEnd ?? null, keys: [], last: now, ime: false }
}
/** What came since the burst began. Some tablets hide the keys from the page, so then it is read from the field. */
function content(b: Burst): { text: string; before: string; avg: number } | null {
  if (!b.keys.length) return null
  const i = b.ime ? 0 : scanStart(b.keys), first = b.keys[i]
  let text = b.keys.slice(i).map((k) => k.ch).join('')
  if (b.ime) {
    if (!b.el || b.from == null || b.to == null) return null
    text = b.el.value.slice(b.from, b.el.value.length - (first.before.length - b.to))
  }
  return { text, before: first.before, avg: (b.last - first.t) / Math.max(1, text.length - 1) }
}
function put(el: Field, value: string) {
  if (el.value !== value) el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  if (el instanceof HTMLSelectElement) el.dispatchEvent(new Event('change', { bubbles: true }))
}
function finish(e?: KeyboardEvent): boolean {
  const b = burst, c = b && content(b)
  clearTimeout(timer)
  burst = null
  if (!b || !c || !listeners.length) return false
  const read = readBurst(c.text, c.avg, !b.el ? 'none' : isCell(b.el, false) ? 'number' : 'text')
  if (!read) return false
  e?.preventDefault()
  e?.stopImmediatePropagation()
  if (!e) mute = b.last + 700
  const el = b.el?.isConnected ? b.el : null
  if (read !== 'other' && el && isCell(el, true) && !c.before) {
    // An empty EAN field is the one place where a scan belongs. Then go on to the next row, whatever the scanner ends with.
    put(el, read.code)
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    return true
  }
  if (el) { put(el, c.before); el.blur() }
  if (read === 'other') {
    beep(false)
    toast('Det var ingen streckkod för varan, till exempel en QR-kod. Skanna strecken med siffror under.', { bad: true })
  } else listeners[listeners.length - 1](read.code)
  return true
}
const again = () => { clearTimeout(timer); timer = window.setTimeout(() => finish(), STALL + 20) }

function onKey(e: KeyboardEvent) {
  const now = e.timeStamp
  // Only real keys: the Enter made in finish() must reach the field.
  if (!e.isTrusted || /^(Shift|AltGraph|CapsLock|NumLock)$/.test(e.key)) return
  if (e.key === 'Enter' || e.key === 'Tab') {
    if (burst && now - burst.last <= STALL) finish(e)
    else burst = null
    if (now < mute) { e.preventDefault(); e.stopImmediatePropagation() }
    return
  }
  mute = 0
  // A key held down repeats as quickly as a scanner.
  if (e.repeat) { burst = null; return }
  const hidden = e.key === 'Unidentified' || e.key === 'Process' || e.keyCode === 229
  if (!hidden && (e.key.length !== 1 || ((e.ctrlKey || e.metaKey || e.altKey) && !e.getModifierState('AltGraph')))) {
    // A control character inside a 2D code separates its parts. Anything else is a person using the keyboard.
    if (!(e.ctrlKey && burst && burst.keys.length > 8 && now - burst.last <= STALL)) burst = null
    else { e.preventDefault(); burst.last = now }
    return
  }
  const el = fieldOf(e.target)
  if (!burst || burst.el !== el || now - burst.last > STALL) burst = begin(el, now)
  // A space from a 2D code must not press the button that has focus.
  if (!el && e.key === ' ' && burst.keys.length > 2) e.preventDefault()
  if (hidden) burst.ime = true
  burst.keys.push({ t: now, ch: hidden ? '' : e.key, before: el?.value ?? '' })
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
