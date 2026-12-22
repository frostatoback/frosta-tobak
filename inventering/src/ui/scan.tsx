import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { cameraError, startCamera } from '../lib/camera.ts'
import { cleanEan, eanOk, fmtInt, fold, parseQty } from '../lib/num.ts'
import { useStore } from '../lib/store.ts'
import { Cell } from './cell.tsx'
import { beep, Icon, Sheet, Thumb, toast } from './kit.tsx'

/** Handheld scanners act as keyboards: a burst of characters ending with Enter. */
export function useHandScanner(onCode: (c: string) => void, active = true) {
  const fn = useRef(onCode)
  fn.current = onCode
  useEffect(() => {
    if (!active) return
    let buf = '', last = 0
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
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
    return () => window.removeEventListener('keydown', key, true)
  }, [active])
}

type Hit = { key: number; id: number; field: 'lager' | 'butik'; n: number }
type Place = 'lager' | 'butik'

/** Counts by scanning. With `pick` it only returns the first code. */
export function ScanSheet({ onClose, title, pick, first, onOpen }: { onClose: () => void; title?: string; pick?: (code: string) => void; first?: string; onOpen?: (id: number) => void }) {
  const s = useStore()
  const [place, setPlaceRaw] = useState<Place>(() => (localStorage.getItem('xv-place') === 'butik' ? 'butik' : 'lager'))
  const [err, setErr] = useState('')
  const [live, setLive] = useState(false)
  const [hits, setHits] = useState<Hit[]>([])
  const [unknown, setUnknown] = useState('')
  const [manual, setManual] = useState('')
  const [tries, setTries] = useState(0)
  const video = useRef<HTMLVideoElement>(null)
  const seq = useRef(0)
  const setPlace = (p: Place) => { setPlaceRaw(p); localStorage.setItem('xv-place', p) }

  const count = (id: number, n: number) => {
    s.addCount(id, place, n)
    setHits((h) => [{ key: ++seq.current, id, field: place, n }, ...h].slice(0, 30))
  }
  const onCode = (raw: string) => {
    const code = cleanEan(raw)
    if (!code) return
    if (pick) { beep(true); return pick(code) }
    if (unknown) return
    const f = s.findEan(code)
    if (!f) { beep(false); return setUnknown(code) }
    const r = s.rows.get(f.id)!, why = s.reason(r)
    if (why) { beep(false); return toast(`${r.name} ingår inte i listan (${why}). Inget räknades.`, { bad: true }) }
    if (f.pack && !s.article(f.id).packSize) { beep(false); return toast(`Paket-EAN för ${r.name}, men antal styck i paketet saknas. Fyll i det på artikeln.`, { bad: true, action: onOpen && { label: 'Öppna', run: () => onOpen(f.id) } }) }
    beep(true)
    count(f.id, f.pack ? s.article(f.id).packSize! : 1)
  }
  const codeRef = useRef(onCode)
  codeRef.current = onCode
  useHandScanner((c) => codeRef.current(c))
  useEffect(() => { if (first) codeRef.current(first) }, [])
  useEffect(() => {
    let stop = () => {}, gone = false
    setErr('')
    startCamera(video.current!, (c) => codeRef.current(c)).then((f) => { if (gone) f(); else { stop = f; setLive(true) } }, (e) => !gone && setErr(cameraError(e)))
    return () => { gone = true; setLive(false); stop() }
  }, [tries])

  const top = hits[0], line = top && s.line(top.id)
  const undo = () => { if (!top) return; s.addCount(top.id, top.field, -top.n); setHits((h) => h.slice(1)) }
  return (
    <Sheet title={title ?? 'Skanna och räkna'} onClose={onClose} wide={!pick}>
      <div class={pick ? 'scan pick' : 'scan'}>
        <div class="cam">
          <video ref={video} playsInline muted aria-label="Kamerabild" />
          {live && <span class="frame" />}
          {err ? <div class="cam-err"><p>{err}</p><button type="button" class="btn" onClick={() => setTries((n) => n + 1)}>Försök igen</button></div> : !live && <p class="cam-err">Startar kameran …</p>}
        </div>
        <div class="scan-side">
          {!pick && <div class="seg" role="radiogroup" aria-label="Var räknar du?">
            {(['lager', 'butik'] as const).map((p) => <button type="button" key={p} role="radio" aria-checked={place === p} class={place === p ? 'on' : ''} onClick={() => setPlace(p)}>{p === 'lager' ? 'I lager' : 'I butiken'}</button>)}
          </div>}
          <form class="with-btn" onSubmit={(e) => { e.preventDefault(); const v = manual; setManual(''); onCode(v) }}>
            <input class="cell" type="text" inputMode="numeric" value={manual} placeholder="Eller skriv koden" aria-label="Skriv EAN" maxLength={20} onInput={(e) => setManual(e.currentTarget.value)} />
            <button class="btn" disabled={!manual.trim()}>OK</button>
          </form>
          {unknown && !pick && <LinkEan code={unknown} onDone={(id, n) => { setUnknown(''); if (id) count(id, n ?? 1) }} />}
          {!unknown && !pick && (line ? (
            <div class="hit" key={top.key}>
              <div class="hit-top"><Thumb src={line.row?.img ?? ''} name={line.name} size={56} /><div><b>{line.name}</b><span>Art.nr {line.sku}</span></div></div>
              <div class="hit-n"><span>+{fmtInt(top.n)} {top.field === 'lager' ? 'i lager' : 'i butiken'}</span>
                <label>Antal nu<Cell id={line.id} name={line.name} col={top.field} value={line[top.field]} /></label></div>
              <button type="button" class="btn" onClick={undo}><Icon n="undo" s={18} />Ångra senaste</button>
            </div>
          ) : <p class="hint">Rikta kameran mot streckkoden. Varje skanning lägger till 1 styck, eller hela paketet om det är paketets EAN. Är koden okänd kopplar du den till en artikel en gång, sedan känner appen igen den.</p>)}
          {!pick && hits.length > 1 && <ol class="hits">{hits.slice(1, 7).map((h) => <li key={h.key}><span>{s.line(h.id)?.name}</span><em>+{h.n} {h.field}</em></li>)}</ol>}
        </div>
      </div>
    </Sheet>
  )
}

function LinkEan({ code, onDone }: { code: string; onDone: (id?: number, n?: number) => void }) {
  const s = useStore()
  const [q, setQ] = useState('')
  const [id, setId] = useState(0)
  const [kind, setKind] = useState<'eanUnit' | 'eanPack'>('eanUnit')
  const [size, setSize] = useState('')
  const found = useMemo(() => {
    const w = fold(q).split(/\s+/).filter(Boolean)
    return w.length ? s.lines().filter((l) => { const h = fold(`${l.name} ${l.sku}`); return w.every((x) => h.includes(x)) }).slice(0, 25) : []
  }, [q, s.listV])
  const sel = id ? s.line(id) : undefined
  const n = kind === 'eanPack' ? parseQty(size) : 1
  const link = () => {
    if (!sel || !n) return
    const clash = s.setEan(id, kind, code)
    if (clash) return toast(`Koden används redan av ${clash.name}.`, { bad: true })
    if (kind === 'eanPack') s.patchArticle(id, { packSize: n })
    onDone(id, n)
  }
  return (
    <div class="link">
      <p class="note"><b>{code}</b> är inte kopplad till någon artikel{eanOk(code) ? '.' : ', och kontrollsiffran stämmer inte. Skanna gärna en gång till.'}</p>
      {!sel ? <>
        <input class="cell" type="search" value={q} autofocus placeholder="Sök artikel att koppla till" aria-label="Sök artikel att koppla till" onInput={(e) => setQ(e.currentTarget.value)} />
        <ul class="pick-list">{found.map((l) => <li key={l.id}><button type="button" onClick={() => { setId(l.id); if (l.eanUnit) setKind('eanPack') }}><b>{l.name}</b><span>{l.sku}</span></button></li>)}
          {q && !found.length && <li class="hint">Ingen artikel matchar.</li>}</ul>
      </> : <>
        <button type="button" class="chosen" onClick={() => setId(0)}><b>{sel.name}</b><span>Byt</span></button>
        <div class="seg" role="radiogroup" aria-label="Vad gäller koden?">
          <button type="button" role="radio" aria-checked={kind === 'eanUnit'} class={kind === 'eanUnit' ? 'on' : ''} onClick={() => setKind('eanUnit')}>Styck</button>
          <button type="button" role="radio" aria-checked={kind === 'eanPack'} class={kind === 'eanPack' ? 'on' : ''} onClick={() => setKind('eanPack')}>Paket</button>
        </div>
        {sel[kind] && <p class="err">Ersätter {sel[kind]}.</p>}
        {kind === 'eanPack' && <label class="field"><span>Antal styck i paketet</span><input class="cell" type="text" inputMode="numeric" maxLength={4} value={size} onInput={(e) => setSize(e.currentTarget.value)} /></label>}
      </>}
      <div class="row-btns"><button type="button" class="btn" onClick={() => onDone()}>Hoppa över</button><button type="button" class="btn primary" disabled={!sel || !n} onClick={link}>Koppla och räkna</button></div>
    </div>
  )
}
