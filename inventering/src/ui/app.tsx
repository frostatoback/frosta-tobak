import { Component, type ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { COMPANY, ORGNO } from '../lib/company.ts'
import { warmUp } from '../lib/camera.ts'
import { native } from '../lib/shop.ts'
import { claim } from '../lib/single.ts'
import { checkBackup, store, useStore } from '../lib/store.ts'
import { Detail } from './detail.tsx'
import { FilesView } from './files.tsx'
import { beep, Confirms, Icon, toast } from './kit.tsx'
import { ListView } from './list.tsx'
import { ScanSheet, useHandScanner } from './scan.tsx'
import { SettingsView } from './settings.tsx'
import { ShopView } from './shop.tsx'
import { getWaiting } from '../lib/waiting.ts'
import { sync, syncState } from './sync.ts'

const VIEWS = { lista: 'Inventering', butik: 'Butiken', filer: 'Filer', mer: 'Inställningar' }
type View = keyof typeof VIEWS

async function boot() {
  await store.open()
  if (![...store.rows.keys()].some((id) => id > 0)) {
    // The app ships with a full copy of the catalogue, so it works before the first sync and without network.
    const seed = await (await fetch(new URL('catalog-seed.json', document.baseURI))).json()
    await store.applyCatalog(seed, { seed: true, at: seed.at })
  }
  void navigator.storage?.persist?.()
}

/** Shown when nothing else can be: the app could not start, or it stopped on an error. */
function Stopped({ text }: { text: string }) {
  const [err, setErr] = useState('')
  const restore = async (f?: File) => {
    if (!f) return
    try { await store.restore(checkBackup(JSON.parse(await f.text()))); location.reload() } catch (e) { setErr(e instanceof SyntaxError ? 'Filen är inte en säkerhetskopia från den här appen.' : e instanceof Error ? e.message : String(e)) }
  }
  return (
    <div class="boot"><img src="./icons/icon-192.png" width={96} height={96} alt="" />
      <p>Appen stannade på ett fel. Det du har matat in är sparat.<br /><small class="hint">{text}</small></p>
      <button type="button" class="btn primary" onClick={() => location.reload()}>Starta om appen</button>
      <label class="btn">Återställ från säkerhetskopia<input type="file" hidden onChange={(e) => restore(e.currentTarget.files?.[0])} /></label>
      {err && <p class="err">{err}</p>}</div>
  )
}
export class Guard extends Component<{ children: ComponentChildren }, { err: string }> {
  state = { err: '' }
  static getDerivedStateFromError(e: unknown) { return { err: e instanceof Error ? e.message : String(e) } }
  render() { return this.state.err ? <Stopped text={this.state.err} /> : this.props.children }
}

export function App() {
  const s = useStore()
  const [state, setState] = useState<'load' | 'ok' | 'taken' | string>('load')
  const [view, setViewRaw] = useState<View>(() => { const h = location.hash.slice(1); return h in VIEWS ? (h as View) : 'lista' })
  const [open, setOpen] = useState(0)
  const [scan, setScan] = useState<{ first?: string; key: number } | null>(null)
  const st = syncState()
  const setView = (v: View) => { setViewRaw(v); history.replaceState(null, '', `#${v}`) }

  const start = async (steal: boolean) => {
    try {
      if (!(await claim(steal, () => { store.lost = true; setState('taken') }))) return setState('taken')
      await boot()
      setState('ok')
      setTimeout(warmUp, 1500)
      if (navigator.onLine && Date.now() - (store.report?.at ?? 0) > 6 * 3600e3) void sync(false)
    } catch (e) { setState(e instanceof Error ? e.message : String(e)) }
  }
  useEffect(() => {
    const take = location.search === '?ta-over'
    if (take) history.replaceState(null, '', `${location.pathname}${location.hash}`)
    void start(take)
    if (!native() && 'serviceWorker' in navigator && import.meta.env.PROD) {
      void import('virtual:pwa-register').then(({ registerSW }) => {
        const update = registerSW({ onNeedRefresh: () => toast('En ny version av appen finns.', { action: { label: 'Uppdatera', run: () => void update(true) } }) })
      })
    }
    // iPad covers the page with the keyboard instead of shrinking it, so follow the visible area.
    const vv = window.visualViewport
    const fit = () => {
      const h = vv?.height ?? innerHeight
      document.documentElement.style.setProperty('--vh', `${h}px`)
      document.documentElement.classList.toggle('low', h < 560)
      if (vv && vv.offsetTop) scrollTo(0, 0)
    }
    fit()
    vv?.addEventListener('resize', fit)
    window.addEventListener('resize', fit)
    return () => { vv?.removeEventListener('resize', fit); window.removeEventListener('resize', fit) }
  }, [])
  // The tablet's back button: close the top dialog, then return to the list, then leave the app.
  useEffect(() => {
    window.xvBack = () => {
      const d = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].pop()
      if (d) {
        d.dispatchEvent(new Event('cancel', { cancelable: true }))
        return true
      }
      if (view === 'lista') return false
      setView('lista')
      return true
    }
  }, [view])
  const scanNo = useRef(0)
  const startScan = (first?: string) => {
    if (s.locked) return toast('Inventeringen är låst. Lås upp den för att räkna.', { bad: true })
    setOpen(0)
    setScan({ first, key: ++scanNo.current })
  }
  // A code from a handheld scanner counts wherever you are, also with an article open. Other dialogs must be answered first.
  useHandScanner((code) => {
    if (state !== 'ok') return
    if (document.querySelector('dialog[open]:not([data-kind=detail])')) { beep(false); return toast(`${code} räknades inte. Stäng rutan först.`, { bad: true }) }
    startScan(code)
  })

  const waiting = state === 'ok' && !s.locked ? getWaiting(s.active).length : 0

  if (state === 'taken') return (
    <div class="boot"><img src="./icons/icon-192.png" width={96} height={96} alt="" />
      <p>Inventeringen är öppen i ett annat fönster.<br /><small class="hint">Bara ett fönster i taget kan räkna, så att inget skrivs över.</small></p>
      <button type="button" class="btn primary" onClick={() => { if (store.lost) location.replace(`${location.pathname}?ta-over`); else { setState('load'); void start(true) } }}>Använd det här fönstret</button></div>
  )
  if (state === 'load') return <div class="boot"><img src="./icons/icon-192.png" width={96} height={96} alt="" /><p>Öppnar inventeringen …</p></div>
  if (state !== 'ok') return <Stopped text={state} />
  return (
    <div class="app">
      <header class="bar">
        <div class="brand"><img src="./icons/mark.svg" width={40} height={40} alt="" /><div><b>{COMPANY}</b><span>{ORGNO}</span></div></div>
        <nav aria-label="Huvudmeny">{(Object.keys(VIEWS) as View[]).map((v) => (
          <button type="button" key={v} class={view === v ? 'on' : ''} aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)}>{VIEWS[v]}{v === 'butik' && st.busy && <i class="spin" />}</button>
        ))}</nav>
        <button type="button" class="btn scan-btn" onClick={() => startScan()} disabled={s.locked}><Icon n="scan" />Skanna{waiting > 0 && <i class="badge" title="Koder som väntar på en artikel">{waiting}</i>}</button>
      </header>
      {s.saveError && <p class="banner" role="alert"><Icon n="warn" />Det går inte att spara på plattan just nu ({s.saveError}). Frigör utrymme och spara en säkerhetskopia under Filer innan du räknar vidare.</p>}
      <main>
        {view === 'lista' && <ListView onOpen={setOpen} onScan={startScan} />}
        {view === 'butik' && <ShopView onOpen={setOpen} />}
        {view === 'filer' && <FilesView />}
        {view === 'mer' && <SettingsView />}
      </main>
      {scan && <ScanSheet key={scan.key} first={scan.first} onClose={() => setScan(null)} onOpen={setOpen} />}
      {open !== 0 && <Detail key={open} id={open} onClose={() => setOpen(0)} onScan={startScan} />}
      <Confirms />
    </div>
  )
}
