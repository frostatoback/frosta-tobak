import { useEffect, useState } from 'preact/hooks'
import { COMPANY, ORGNO } from '../lib/company.ts'
import { native } from '../lib/shop.ts'
import { store, useStore } from '../lib/store.ts'
import { Detail } from './detail.tsx'
import { FilesView } from './files.tsx'
import { Confirms, Icon, Toasts, toast } from './kit.tsx'
import { ListView } from './list.tsx'
import { ScanSheet, useHandScanner } from './scan.tsx'
import { SettingsView } from './settings.tsx'
import { ShopView } from './shop.tsx'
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

export function App() {
  const s = useStore()
  const [state, setState] = useState<'load' | 'ok' | string>('load')
  const [view, setViewRaw] = useState<View>(() => { const h = location.hash.slice(1); return h in VIEWS ? (h as View) : 'lista' })
  const [open, setOpen] = useState(0)
  const [scan, setScan] = useState<{ first?: string } | null>(null)
  const st = syncState()
  const setView = (v: View) => { setViewRaw(v); history.replaceState(null, '', `#${v}`) }

  useEffect(() => {
    boot().then(() => {
      setState('ok')
      if (navigator.onLine && Date.now() - (store.report?.at ?? 0) > 6 * 3600e3) void sync(false)
    }, (e) => setState(e instanceof Error ? e.message : String(e)))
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
  const startScan = (first?: string) => (s.locked ? toast('Inventeringen är låst. Lås upp den för att räkna.', { bad: true }) : setScan({ first }))
  useHandScanner(startScan, state === 'ok' && !scan && !open)

  if (state !== 'ok') return (
    <div class="boot"><img src="./icons/icon-192.png" width={96} height={96} alt="" />
      {state === 'load' ? <p>Öppnar inventeringen …</p> : <><p>Appen kunde inte starta: {state}</p><button type="button" class="btn" onClick={() => location.reload()}>Försök igen</button></>}
      <Toasts /></div>
  )
  return (
    <div class="app">
      <header class="bar">
        <div class="brand"><img src="./icons/mark.svg" width={40} height={40} alt="" /><div><b>{COMPANY}</b><span>{ORGNO}</span></div></div>
        <nav aria-label="Huvudmeny">{(Object.keys(VIEWS) as View[]).map((v) => (
          <button type="button" key={v} class={view === v ? 'on' : ''} aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)}>{VIEWS[v]}{v === 'butik' && st.busy && <i class="spin" />}</button>
        ))}</nav>
        <button type="button" class="btn scan-btn" onClick={() => startScan()} disabled={s.locked}><Icon n="scan" />Skanna</button>
      </header>
      {s.saveError && <p class="banner" role="alert"><Icon n="warn" />Det går inte att spara på plattan just nu ({s.saveError}). Frigör utrymme och spara en säkerhetskopia under Filer innan du räknar vidare.</p>}
      <main>
        {view === 'lista' && <ListView onOpen={setOpen} onScan={startScan} />}
        {view === 'butik' && <ShopView onOpen={setOpen} />}
        {view === 'filer' && <FilesView />}
        {view === 'mer' && <SettingsView />}
      </main>
      {scan && <ScanSheet first={scan.first} onClose={() => setScan(null)} onOpen={setOpen} />}
      {open !== 0 && <Detail key={open} id={open} onClose={() => setOpen(0)} />}
      <Confirms />
      <Toasts />
    </div>
  )
}
