import { render, type ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { native } from '../lib/shop.ts'
import { store } from '../lib/store.ts'

const PATHS = {
  search: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.5 15.5 20 20',
  scan: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 8v8M11 8v8M13.5 8v8M16 8v8',
  close: 'M6 6l12 12M18 6 6 18',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z',
  sync: 'M20 11a8 8 0 0 0-14.3-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4L20 15M20 20v-5h-5',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  check: 'M5 12.500l4.5 4.500L19 7.5',
  warn: 'M12 4 2.8 20h18.400L12 4zM12 10v4.500M12 17.200v.1',
  file: 'M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5',
  share: 'M12 15V4M8 7.5 12 3.500l4 4M6 12H5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1h-1',
  undo: 'M8 5 4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-3',
  list: 'M4 6h16M4 12h16M4 18h16',
}
export type IconName = keyof typeof PATHS
export const Icon = ({ n, s = 20 }: { n: IconName; s?: number }) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={PATHS[n]} /></svg>
)

const open: HTMLDialogElement[] = []
/** What is on top right now: the kind of the front dialog, or '' when none is open. */
export const topKind = () => (open.length ? open[open.length - 1].dataset.kind ?? 'other' : '')
export function Sheet({ title, onClose, children, wide, foot, kind }: { title: string; onClose: () => void; children: ComponentChildren; wide?: boolean; foot?: ComponentChildren; kind?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!, from = document.activeElement as HTMLElement | null
    el.showModal()
    // An Enter from a scanner must not press the close button, which otherwise gets the focus.
    if (kind === 'scan' || kind === 'try') el.focus()
    open.push(el)
    placeToasts()
    return () => {
      open.splice(open.indexOf(el), 1)
      placeToasts()
      el.close()
      // Back to the row it was opened from. Not to a text field: that would raise the tablet's keyboard.
      if (from?.isConnected && !(from instanceof HTMLInputElement)) from.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog ref={ref} tabIndex={-1} class={wide ? 'sheet wide' : 'sheet'} aria-label={title} data-kind={kind}
      onCancel={(e) => { e.preventDefault(); onClose() }}
      onMouseDown={(e) => { if (e.target === ref.current) onClose() }}>
      <div class="sheet-in">
        <header><h2>{title}</h2><button type="button" class="ibtn" onClick={onClose} aria-label="Stäng"><Icon n="close" /></button></header>
        <div class="sheet-body">{children}</div>
        {foot && <footer>{foot}</footer>}
      </div>
    </dialog>
  )
}

type ToastMsg = { id: number; text: string; bad?: boolean; action?: { label: string; run: () => void } }
let toasts: ToastMsg[] = [], toastNo = 0
const host = typeof document === 'undefined' ? null : document.createElement('div')
if (host) {
  host.className = 'toasts'
  host.setAttribute('role', 'status')
  host.setAttribute('aria-live', 'polite')
  host.setAttribute('popover', 'manual')
}
/** An open dialog makes the rest of the page dead to touch, so messages with buttons have to sit inside the top one. */
function placeToasts() {
  if (!host) return
  const home = open[open.length - 1] ?? document.body
  if (host.parentNode !== home) home.append(host)
  if (!host.showPopover) return
  const shown = host.matches(':popover-open')
  if (toasts.length && !shown) host.showPopover()
  if (!toasts.length && shown) host.hidePopover()
}
const setToasts = (l: ToastMsg[]) => {
  toasts = l
  if (!host) return
  render(<>{l.map((t) => (
    <div key={t.id} class={t.bad ? 'toast bad' : 'toast'}>
      <span>{t.text}</span>
      {t.action && <button type="button" onClick={() => { drop(t.id); t.action!.run() }}>{t.action.label}</button>}
      <button type="button" class="x" aria-label="Stäng meddelandet" onClick={() => drop(t.id)}><Icon n="close" s={16} /></button>
    </div>
  ))}</>, host)
  placeToasts()
}
const drop = (id: number) => setToasts(toasts.filter((t) => t.id !== id))
/** Takes away old warnings once things have gone right. */
export const calm = () => { if (toasts.some((t) => t.bad)) setToasts(toasts.filter((t) => !t.bad)) }
export function toast(text: string, o: { bad?: boolean; action?: ToastMsg['action'] } = {}) {
  const id = ++toastNo
  // The same message twice is shown once, and never more than two at a time.
  setToasts([...toasts.filter((t) => t.text !== text).slice(-1), { id, text, ...o }])
  setTimeout(() => drop(id), o.action ? 10_000 : o.bad ? 7000 : 3500)
}

/** Runs one thing at a time: a double tap on a button does not do the work twice. */
export function useOnce() {
  const busy = useRef(false)
  return async (f: () => unknown) => {
    if (busy.current) return
    busy.current = true
    try { await f() } finally { busy.current = false }
  }
}

type Ask = { title: string; body: ComponentChildren; yes: string; danger?: boolean; done: (ok: boolean) => void }
let askFn: (a: Ask) => void = () => {}
export const confirmBox = (title: string, body: ComponentChildren, yes: string, danger = false) => new Promise<boolean>((done) => askFn({ title, body, yes, danger, done }))
export const confirmText = (title: string, text: string, yes: string) => confirmBox(title, <p>{text}</p>, yes)
export function Confirms() {
  const [a, set] = useState<Ask | null>(null)
  useEffect(() => { askFn = set }, [])
  if (!a) return null
  const end = (ok: boolean) => { set(null); a.done(ok) }
  return (
    <Sheet title={a.title} onClose={() => end(false)} foot={<>
      <button type="button" class="btn" onClick={() => end(false)}>Avbryt</button>
      <button type="button" class={a.danger ? 'btn danger' : 'btn primary'} onClick={() => end(true)}>{a.yes}</button>
    </>}>{a.body}</Sheet>
  )
}

let audio: AudioContext | undefined
export function beep(ok: boolean) {
  navigator.vibrate?.(ok ? 40 : [60, 60, 60])
  if (!store.settings.sound) return
  const n = native()
  if (n) return n.beep(ok)
  try {
    audio ??= new AudioContext()
    void audio.resume()
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime
    o.frequency.value = ok ? 1320 : 260
    g.gain.setValueAtTime(0.12, t)
    g.gain.exponentialRampToValueAtTime(0.001, t + (ok ? 0.12 : 0.35))
    o.connect(g).connect(audio.destination)
    o.start(t)
    o.stop(t + 0.4)
  } catch { /* sound is a bonus */ }
}

export function Thumb({ src, name, size }: { src: string; name: string; size: number }) {
  const [bad, set] = useState(false)
  useEffect(() => set(false), [src])
  return src && !bad
    ? <img class="thumb" src={src} width={size} height={size} alt="" loading="lazy" decoding="async" onError={() => set(true)} />
    : <span class="thumb none" style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true">{name.slice(0, 1)}</span>
}

export const when = (t: number) => {
  const d = new Date(t), same = d.toDateString() === new Date().toDateString()
  return `${same ? 'i dag' : d.toLocaleDateString('sv-SE')} ${d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}`
}
