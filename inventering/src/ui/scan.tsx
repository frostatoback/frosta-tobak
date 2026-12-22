import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { cameraError, startCamera, type Camera } from '../lib/camera.ts'
import { cleanEan, codeOk, eanOk, fmtInt, fold, looksLikeEan, parseQty } from '../lib/num.ts'
import { useStore } from '../lib/store.ts'
import { suggest } from '../lib/suggest.ts'
import { getWaiting, setWaiting, type Waiting } from '../lib/waiting.ts'
import { Cell } from './cell.tsx'
import { beep, calm, confirmBox, Icon, Sheet, Thumb, toast, useOnce } from './kit.tsx'

/** Only the part of the app that is on top gets the code. */
const listeners: object[] = []
/** Handheld scanners act as keyboards: a burst of characters ending with Enter. */
export function useHandScanner(onCode: (c: string) => void) {
  const fn = useRef(onCode)
  fn.current = onCode
  useEffect(() => {
    const me = {}
    listeners.push(me)
    let buf = '', last = 0
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (listeners[listeners.length - 1] !== me) return
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return
      const now = performance.now()
      if (now - last > 120) buf = ''
      last = now
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (buf.length >= 8) { e.preventDefault(); e.stopPropagation(); fn.current(buf) }
        buf = ''
      } else if (/^[0-9A-Za-z-]$/.test(e.key) && !e.ctrlKey && !e.metaKey) buf += e.key
    }
    window.addEventListener('keydown', key, true)
    return () => { listeners.splice(listeners.indexOf(me), 1); window.removeEventListener('keydown', key, true) }
  }, [])
}

type Place = 'lager' | 'butik'
/** `undo` puts back a link made with the same tap. */
type Hit = { key: number; id: number; field: Place; n: number; undo?: () => void }
type Source = 'cam' | 'hand'
const WHERE = { lager: 'i lager', butik: 'i butiken' }

/** Counts by scanning. With `pick` it only returns the first code. */
export function ScanSheet({ onClose, title, pick, first, onOpen }: { onClose: () => void; title?: string; pick?: (code: string) => void; first?: string; onOpen?: (id: number) => void }) {
  const s = useStore()
  const [place, setPlaceRaw] = useState<Place>(() => (localStorage.getItem('xv-place') === 'butik' ? 'butik' : 'lager'))
  const [err, setErr] = useState('')
  const [cam, setCam] = useState<Camera | null>(null)
  const [light, setLight] = useState(false)
  // Someone who started with a handheld scanner does not need the camera, and it must not count the same box as well.
  const [useCam, setUseCam] = useState(!first)
  const [hits, setHits] = useState<Hit[]>([])
  const [unknown, setUnknownRaw] = useState<Waiting | null>(null)
  const [wait, setWaitRaw] = useState(() => getWaiting(s.active))
  const [manual, setManual] = useState('')
  const [tries, setTries] = useState(0)
  const video = useRef<HTMLVideoElement>(null)
  const seq = useRef(0)
  // Codes can come faster than the screen is redrawn, so the scanner always reads the latest values here.
  const now = useRef({ unknown, wait, place })
  const setUnknown = (u: Waiting | null) => { now.current.unknown = u; setUnknownRaw(u) }
  const setWait = (l: Waiting[]) => { now.current.wait = l; setWaiting(s.active, l); setWaitRaw(l) }
  const setPlace = (p: Place) => {
    now.current.place = p
    setPlaceRaw(p)
    localStorage.setItem('xv-place', p)
    if (now.current.unknown) setUnknown({ ...now.current.unknown, place: p })
  }

  const count = (id: number, n: number, field: Place, undo?: () => void) => {
    s.addCount(id, field, n)
    calm()
    setHits((h) => [{ key: ++seq.current, id, field, n, undo }, ...h].slice(0, 60))
  }
  const later = () => {
    const u = now.current.unknown
    if (!u) return
    setWait([...now.current.wait.filter((x) => x.code !== u.code), u])
    setUnknown(null)
  }
  const onCode = (raw: string, src: Source) => {
    const code = cleanEan(raw), u = now.current.unknown
    if (!code) return
    if (!codeOk(code)) { beep(false); return toast(`"${raw}" är inte en EAN-kod.`, { bad: true }) }
    if (pick) { beep(true); return pick(code) }
    if (u) {
      // The camera rests while a code is being linked. A handheld scan is on purpose, so it always goes through.
      if (src === 'cam') return
      if (code === u.code) { beep(true); return setUnknown({ ...u, n: u.n + 1 }) }
      later()
    }
    const f = s.findEan(code)
    if (!f) {
      beep(false)
      const old = now.current.wait.find((x) => x.code === code)
      if (old) setWait(now.current.wait.filter((x) => x !== old))
      return setUnknown({ code, n: (old?.n ?? 0) + 1, place: now.current.place })
    }
    const r = s.rows.get(f.id)!, why = s.reason(r)
    if (why) { beep(false); return toast(`${r.name} ingår inte i listan (${why}). Inget räknades.`, { bad: true }) }
    if (f.pack && !s.article(f.id).packSize) { beep(false); return toast(`Paket-EAN för ${r.name}, men antal styck i paketet saknas. Fyll i det på artikeln och skanna igen.`, { bad: true, action: onOpen && { label: 'Öppna', run: () => onOpen(f.id) } }) }
    beep(true)
    count(f.id, f.pack ? s.article(f.id).packSize! : 1, now.current.place)
  }
  const codeRef = useRef(onCode)
  codeRef.current = onCode
  useHandScanner((c) => codeRef.current(c, 'hand'))
  useEffect(() => { if (first) codeRef.current(first, 'hand') }, [])
  useEffect(() => {
    if (!useCam) return
    let c: Camera | null = null, gone = false
    setErr('')
    startCamera(video.current!, (x) => codeRef.current(x, 'cam')).then((x) => { if (gone) x.stop(); else { c = x; setCam(x) } }, (e) => !gone && setErr(cameraError(e)))
    return () => { gone = true; setCam(null); setLight(false); c?.stop() }
  }, [tries, useCam])

  const top = hits[0], line = top && s.line(top.id)
  const undo = () => { if (!top) return; s.addCount(top.id, top.field, -top.n); top.undo?.(); setHits((h) => h.slice(1)) }
  // Several scans of the same article in a row are shown as one.
  const runs: { key: number; id: number; field: Place; n: number }[] = []
  for (const h of hits) { const r = runs[runs.length - 1]; if (r && r.id === h.id && r.field === h.field) r.n += h.n; else runs.push({ ...h }) }
  const send = () => { const v = manual; setManual(''); if (v.trim()) onCode(v, 'hand') }
  return (
    <Sheet title={title ?? 'Skanna och räkna'} onClose={() => { later(); onClose() }} wide={!pick}>
      <div class={pick ? 'scan pick' : unknown ? 'scan linking' : 'scan'}>
        <div class="cam">
          {useCam && <video ref={video} playsInline muted aria-label="Kamerabild" />}
          {cam && !unknown && <span class="frame" />}
          {cam?.torch && !unknown && <button type="button" class={light ? 'btn torch on' : 'btn torch'} aria-pressed={light} onClick={() => { void cam.torch!(!light).then(() => setLight(!light), () => toast('Lampan gick inte att tända.', { bad: true })) }}>Lampa</button>}
          {!useCam ? <div class="cam-err"><p>Skanna vidare med handskannern.</p><button type="button" class="btn" onClick={() => setUseCam(true)}>Använd kameran</button></div>
            : err ? <div class="cam-err"><p>{err}</p><button type="button" class="btn" onClick={() => setTries((n) => n + 1)}>Försök igen</button></div>
              : !cam ? <p class="cam-err">Startar kameran …</p>
                : unknown && <p class="cam-err rest">Kameran väntar medan du kopplar koden.</p>}
        </div>
        <div class="scan-side">
          {!pick && <div class="seg" role="radiogroup" aria-label="Var räknar du?">
            {(['lager', 'butik'] as const).map((p) => <button type="button" key={p} role="radio" aria-checked={place === p} class={place === p ? 'on' : ''} onClick={() => setPlace(p)}>{p === 'lager' ? 'I lager' : 'I butiken'}</button>)}
          </div>}
          {!unknown && <form class="with-btn" onSubmit={(e) => { e.preventDefault(); send() }}>
            <input class="cell" type="text" inputMode="numeric" value={manual} placeholder="Eller skriv koden" aria-label="Skriv EAN" maxLength={40} onInput={(e) => setManual(e.currentTarget.value)}
              onKeyDown={(e) => { if (e.key === 'Tab' && looksLikeEan(manual)) { e.preventDefault(); send() } }} />
            <button class="btn" disabled={!manual.trim()}>OK</button>
          </form>}
          {unknown && !pick && <LinkEan key={unknown.code} w={unknown} last={top?.id} onLater={later} onScan={(c) => onCode(c, 'hand')}
            onDone={(id, pcs, back) => { setUnknown(null); beep(true); count(id, pcs * unknown.n, unknown.place, back) }} />}
          {!unknown && !pick && (line ? (
            <div class="hit" key={top.key}>
              <div class="hit-top"><Thumb src={line.row?.img ?? ''} name={line.name} size={56} /><div><b>{line.name}</b><span>Art.nr {line.sku || '–'}</span></div><em>+{fmtInt(runs[0].n)}</em></div>
              <div class="stepper"><label>Antal {WHERE[top.field]} nu</label><div>
                <button type="button" disabled={!line[top.field]} onClick={() => s.addCount(line.id, top.field, -1)} aria-label="Minska"><Icon n="minus" /></button>
                <Cell id={line.id} name={line.name} col={top.field} value={line[top.field]} onScan={(c) => codeRef.current(c, 'hand')} />
                <button type="button" onClick={() => s.addCount(line.id, top.field, 1)} aria-label="Öka"><Icon n="plus" /></button></div></div>
              <button type="button" class="btn" onClick={undo}><Icon n="undo" s={18} />{top.undo ? 'Ångra kopplingen' : 'Ångra senaste skanningen'}</button>
            </div>
          ) : <p class="hint">Rikta kameran mot streckkoden eller använd en handskanner. Varje skanning lägger till 1 styck, eller hela paketet om det är paketets EAN. Har du många likadana skannar du en och skriver antalet.</p>)}
          {!pick && !unknown && runs.length > 1 && <ol class="hits">{runs.slice(1, 6).map((h) => <li key={h.key}><span>{s.line(h.id)?.name}</span><em>+{fmtInt(h.n)} {WHERE[h.field]}</em></li>)}</ol>}
          {!pick && !unknown && wait.length > 0 && <div class="waiting"><h3>Koder som väntar på en artikel ({wait.length})</h3><ul class="wait-list">{wait.map((x) => (
            <li key={x.code}><button type="button" class="btn small" onClick={() => { setWait(wait.filter((y) => y !== x)); setUnknown(x) }}>{x.code}{x.n > 1 && ` × ${x.n}`}</button>
              <button type="button" class="ibtn" aria-label={`Ta bort ${x.code}`} onClick={() => setWait(wait.filter((y) => y !== x))}><Icon n="close" s={16} /></button></li>))}</ul></div>}
        </div>
      </div>
    </Sheet>
  )
}

/** The first time a code is seen: one tap on the right article links it and counts it. */
function LinkEan({ w, last, onDone, onLater, onScan }: { w: Waiting; last?: number; onDone: (id: number, pcs: number, undo: () => void) => void; onLater: () => void; onScan: (code: string) => void }) {
  const s = useStore()
  const once = useOnce()
  const { code } = w
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<'eanUnit' | 'eanPack'>('eanUnit')
  const [size, setSize] = useState('')
  const sizeRef = useRef<HTMLInputElement>(null)
  const guess = useMemo(() => suggest(s, code, last), [code, s.listV])
  const found = useMemo(() => {
    const t = fold(q).split(/\s+/).filter(Boolean)
    return t.length ? s.lines().filter((l) => { const h = fold(`${l.name} ${l.sku}`); return t.every((x) => h.includes(x)) }).slice(0, 40) : guess
  }, [q, guess, s.listV])
  const v = parseQty(size), pcs = kind === 'eanUnit' ? 1 : v && v <= 9999 ? v : 0
  const link = (id: number) => once(async () => {
    if (!pcs) { sizeRef.current?.focus(); return toast('Skriv först hur många styck som är i paketet.', { bad: true }) }
    const l = s.line(id)!, a = s.article(id)
    if (a[kind] && !(await confirmBox('Byta EAN?', <p>{l.name} har redan {a[kind]} som EAN för {kind === 'eanUnit' ? 'styck' : 'paket'}. Den ersätts med {code}.</p>, 'Byt'))) return
    const before = { [kind]: a[kind], packSize: a.packSize }
    s.setEan(id, kind, code)
    if (kind === 'eanPack') s.patchArticle(id, { packSize: pcs })
    onDone(id, pcs, () => s.patchArticle(id, before))
  })
  const own = () => { const name = q.trim(); if (name) void link(s.saveOwn({ name, sku: '' })) }
  return (
    <div class="link">
      <p class="note"><b>{code}</b> är ny{w.n > 1 && `, skannad ${w.n} gånger`}. Tryck på artikeln den hör till, så räknas den och känns igen nästa gång.{!eanOk(code) && ' Kontrollsiffran stämmer inte, så skanna gärna en gång till.'}</p>
      <div class="link-kind">
        <div class="seg" role="radiogroup" aria-label="Vad gäller koden?">
          <button type="button" role="radio" aria-checked={kind === 'eanUnit'} class={kind === 'eanUnit' ? 'on' : ''} onClick={() => setKind('eanUnit')}>Styck</button>
          <button type="button" role="radio" aria-checked={kind === 'eanPack'} class={kind === 'eanPack' ? 'on' : ''} onClick={() => { setKind('eanPack'); setTimeout(() => sizeRef.current?.focus(), 0) }}>Paket</button>
        </div>
        {kind === 'eanPack' && <label>med<input ref={sizeRef} class="cell" type="text" inputMode="numeric" maxLength={40} value={size} aria-label="Antal styck i paketet" aria-invalid={(!!size && !pcs) || undefined} onInput={(e) => setSize(e.currentTarget.value)} />styck</label>}
      </div>
      <input class="cell" type="search" value={q} autofocus={!guess.length} placeholder="Sök namn eller art.nr" aria-label="Sök artikel att koppla till" enterKeyHint="search" onInput={(e) => setQ(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Tab') return
          if (looksLikeEan(q)) { e.preventDefault(); setQ(''); onScan(q) } else if (e.key === 'Enter' && q && found.length === 1) void link(found[0].id)
        }} />
      <ul class="pick-list" aria-label={q ? 'Träffar' : 'Troliga artiklar'}>{found.map((l) => <li key={l.id}><button type="button" onClick={() => link(l.id)}><Thumb src={l.row?.img ?? ''} name={l.name} size={36} /><b>{l.name}</b><span>{l[kind] ? 'har EAN' : l.sku}</span></button></li>)}
        {q.trim() && !found.length && <li><p class="hint">Ingen artikel matchar.</p><button type="button" class="btn" onClick={own}><Icon n="plus" s={18} />Lägg till ”{q.trim().slice(0, 40)}” som egen artikel</button></li>}</ul>
      <div class="row-btns"><button type="button" class="btn" onClick={onLater}>Koppla senare</button></div>
    </div>
  )
}
