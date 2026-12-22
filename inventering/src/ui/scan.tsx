import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { cameraError, startCamera, type Camera } from '../lib/camera.ts'
import { cleanEan, codeOk, eanOk, fmtInt, fold, looksLikeEan, parseQty, pl } from '../lib/num.ts'
import { useStore } from '../lib/store.ts'
import { suggest } from '../lib/suggest.ts'
import type { Waiting } from '../lib/types.ts'
import { Cell } from './cell.tsx'
import { beep, calm, confirmBox, Icon, Sheet, Thumb, toast, topKind, useOnce } from './kit.tsx'
import { gtinIn } from '../lib/scancode.ts'
import { useHandScanner } from './scanner.ts'

type Place = 'lager' | 'butik'
const PLACES = ['lager', 'butik'] as const
const WHERE = { lager: 'i lager', butik: 'i butiken' }
type Added = Partial<Record<Place, number>>
/**
 * `unit` is pieces per scan and `from` is what was counted before it. `keyed` means that a number has been given, so the
 * next scan of the same article is another box and is added to it. `written` is a total written by hand, and `prev` is what
 * the number keys replaced then, so that it can be brought back. `back` puts back codes that were waiting, and `linked` says that a new code was linked by it.
 */
type Hit = { key: number; id: number; add: Added; at: Place; unit: number; before: Record<Place, number | null>; from: Record<Place, number>; keyed?: boolean; written?: boolean; prev?: { hit: Hit; had: Record<Place, number | null> }; back?: () => void; linked?: boolean }
/** Whether an older scan belongs to the same box as the one after it: same article, same place, both pieces or both packages. */
const joins = (older: Hit, h: Hit) => older.id === h.id && !older.keyed && older.at === h.at && older.unit === h.unit
type Source = 'cam' | 'hand' | 'typed'
const signed = (n: number) => `${n < 0 ? '−' : '+'}${fmtInt(Math.abs(n))}`
const addText = (a: Added) => PLACES.filter((p) => a[p]).map((p) => `${signed(a[p]!)} ${WHERE[p]}`).join(', ')

/** Counts by scanning. With `pick` it only returns the first code. */
export function ScanSheet({ onClose, title, pick, first, onOpen, onFront }: { onClose: () => void; title?: string; pick?: (code: string) => void; first?: string; onOpen?: (id: number) => void; onFront?: () => void }) {
  const s = useStore()
  const [place, setPlaceRaw] = useState<Place>(() => (localStorage.getItem('xv-place') === 'butik' ? 'butik' : 'lager'))
  const [err, setErr] = useState('')
  const [cam, setCam] = useState<Camera | null>(null)
  const [light, setLight] = useState(false)
  // Someone who started with a handheld scanner does not need the camera, and it must not count the same box as well.
  const [useCam, setUseCam] = useState(!first && localStorage.getItem('xv-hand') !== '1')
  const [hits, setHits] = useState<Hit[]>([])
  const [linking, setLinkingRaw] = useState('')
  const [manual, setManual] = useState('')
  const [tries, setTries] = useState(0)
  const [pad, setPad] = useState({ key: 0, s: '' })
  const video = useRef<HTMLVideoElement>(null)
  const seq = useRef(0), seenCam = useRef({ code: '', at: 0 })
  // Codes can come faster than the screen is redrawn, so the scanner always reads the latest values here.
  const now = useRef({ linking, place })
  const setLinking = (c: string) => { now.current.linking = c; setLinkingRaw(c) }
  const setPlace = (p: Place) => { now.current.place = p; setPlaceRaw(p); localStorage.setItem('xv-place', p) }

  const count = (id: number, add: Added, unit: number, back?: () => void, linked?: boolean) => {
    const c = s.counts.get(id), before = { lager: c?.lager ?? null, butik: c?.butik ?? null }
    for (const p of PLACES) if (add[p]) s.addCount(id, p, add[p]!)
    calm()
    const p = now.current.place, at = add[p] ? p : p === 'lager' ? 'butik' : 'lager'
    setHits((h) => [{ key: ++seq.current, id, add, at, unit, before, from: { lager: before.lager ?? 0, butik: before.butik ?? 0 }, back, linked }, ...h].slice(0, 500))
  }
  /** Counts a known code. Scans of it that were still waiting belong to the same article and follow along. */
  const known = (f: { id: number; pack: boolean }, code: string, add: Added): boolean => {
    const r = s.rows.get(f.id)!, why = s.reason(r), a = s.article(f.id)
    const no = (text: string, open = false) => { beep(false); toast(text, { bad: true, action: open && onOpen ? { label: 'Öppna', run: () => onOpen(f.id) } : undefined }); return false }
    if (why) return no(`${r.name} ingår inte i listan (${why}). Inget räknades.`)
    if (f.pack && !a.packSize) return no(`Paket-EAN för ${r.name}, men antal styck i paketet saknas. Fyll i det på artikeln och skanna igen.`, true)
    const w = s.waiting.find((x) => x.code === code), n = f.pack ? a.packSize! : 1
    beep(true)
    if (w) {
      s.setWaiting({ code, lager: 0, butik: 0 })
      count(f.id, { lager: w.lager * n, butik: w.butik * n }, n, () => s.setWaiting(w))
      toast(`${code} hör till ${r.name}. Tidigare skanningar som väntade är räknade nu.`)
    }
    if (add.lager || add.butik) count(f.id, { lager: (add.lager ?? 0) * n, butik: (add.butik ?? 0) * n }, n)
    return true
  }
  const onCode = (raw: string, src: Source) => {
    const code = gtinIn(raw) ?? cleanEan(raw), at = now.current.linking
    if (!code) return
    if (topKind() !== 'scan') {
      if (src === 'cam') return
      if (topKind() !== 'detail') { beep(false); return toast(`${code} räknades inte. Svara på frågan först.`, { bad: true }) }
      onFront?.()
    }
    if (src === 'cam') seenCam.current = { code, at: Date.now() }
    // Two readers on the same box would count it twice, so the camera goes off when the handheld scanner is used.
    else if (src === 'hand') {
      localStorage.setItem('xv-hand', '1')
      if (useCam && !pick) {
        setUseCam(false)
        if (cam?.inView() === code || (seenCam.current.code === code && Date.now() - seenCam.current.at < 6000)) return toast('Kameran hade just räknat den, så den räknas inte igen. Kameran är av nu. Skanna vidare med handskannern.')
      }
    }
    if (!codeOk(code)) { beep(false); return toast(`"${raw}" är inte en EAN-kod.`, { bad: true }) }
    if (pick) { beep(true); return pick(code) }
    // The camera rests while a code is being linked. A handheld scan is on purpose, so it always goes through.
    if (at && src === 'cam') return
    const f = s.findEan(code)
    if (f) { setLinking(''); return void known(f, code, { [now.current.place]: 1 }) }
    // Saved as waiting right away. Linking takes it from there.
    const w = s.waiting.find((x) => x.code === code) ?? { code, lager: 0, butik: 0 }
    s.setWaiting({ ...w, [now.current.place]: w[now.current.place] + 1 })
    beep(at === code)
    setLinking(code)
  }
  const openWaiting = (code: string) => { const f = s.findEan(code); if (f) known(f, code, {}); else setLinking(code) }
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

  const w = linking ? s.waiting.find((x) => x.code === linking) : undefined
  const top = hits[0], line = top && s.line(top.id)
  const field: Place = top && !top.add[place] ? top.at : place
  // The scans in a row that make up the latest box, back to the last time a number was given. The keypad replaces these scans.
  const end = hits.findIndex((h, i) => i > 0 && !joins(h, hits[i - 1]))
  const run = hits.slice(0, end < 0 ? hits.length : end), base: Hit = run[run.length - 1]
  const here = base ? (line![field] ?? 0) - base.from[field] : 0
  const unit = base && here % base.unit === 0 ? base.unit : 1
  const many = pad.key === top?.key ? pad.s || '0' : String(Math.max(0, here / unit))
  /** Makes the row of scans one step with a number of its own. */
  const settle = (total: number, written = false) => {
    const add: Added = {}, backs = run.flatMap((x) => x.back ?? [])
    for (const p of PLACES) add[p] = p === field ? total - (base.before[p] ?? 0) : run.reduce((n, h) => n + (h.add[p] ?? 0), 0)
    const c = s.counts.get(top.id), prev = top.written && !written ? { hit: top, had: { lager: c?.lager ?? null, butik: c?.butik ?? null } } : top.prev
    const one: Hit = { ...top, add, at: field, unit, before: base.before, from: { ...base.from, [field]: Math.min(base.from[field], total) }, keyed: true, written, prev, back: backs.length ? () => backs.forEach((f) => f()) : undefined, linked: run.some((x) => x.linked) }
    setHits((h) => [one, ...h.slice(run.length)])
  }
  const press = (d: string) => {
    if (!top) return
    const old = pad.key === top.key ? pad.s : ''
    const t = d === 'back' ? (pad.key === top.key ? old : many).slice(0, -1) : (old + d).replace(/^0+(?=\d)/, '')
    const total = base.from[field] + Number(t) * unit
    if (total > 999999) { beep(false); return toast('Antalet kan vara högst 999 999.', { bad: true }) }
    setPad({ key: top.key, s: t })
    settle(total)
    s.setCount(top.id, field, total)
  }
  const step = (d: number) => {
    const now = line![field] ?? 0, next = Math.min(999999, Math.max(0, now + d))
    s.setCount(top.id, field, next)
    setPad({ key: 0, s: '' })
    setHits((l) => l.map((h, i) => {
      if (i >= run.length) return h
      const n = { ...h, from: { ...h.from, [field]: Math.min(h.from[field], next) } }
      return i ? n : { ...n, add: { ...h.add, [field]: (h.add[field] ?? 0) + next - now }, keyed: true }
    }))
  }
  /** Back to how it was before the latest scan, with everything entered since then. A total written by hand is a step of its own. */
  const undo = () => {
    if (!top) return
    const prev = top.linked ? undefined : top.prev, had = prev?.had ?? top.before
    for (const p of PLACES) s.setCount(top.id, p, had[p])
    if (!prev) top.back?.()
    setPad({ key: 0, s: '' })
    setHits((h) => (prev ? [prev.hit, ...h.slice(1)] : h.slice(1)))
  }
  // Several scans of the same article in a row are shown as one.
  const runs: { key: number; id: number; add: Added; keyed?: boolean }[] = []
  for (const [i, h] of hits.entries()) {
    const r = runs[runs.length - 1]
    if (i && joins(h, hits[i - 1])) for (const p of PLACES) r.add[p] = (r.add[p] ?? 0) + (h.add[p] ?? 0)
    else runs.push({ key: h.key, id: h.id, add: { ...h.add } })
  }
  // A total written by hand holds from now on. What is scanned after it is added.
  const editedRef = useRef(() => {})
  editedRef.current = () => { if (!top) return; setPad({ key: 0, s: '' }); settle(s.counts.get(top.id)?.[field] ?? 0, true) }
  const camera = () => { localStorage.removeItem('xv-hand'); setUseCam(true) }
  const send = () => { const v = manual; setManual(''); if (v.trim()) onCode(v, 'typed') }
  return (
    <Sheet title={title ?? 'Skanna och räkna'} onClose={onClose} wide={!pick} kind="scan">
      <div class={pick ? 'scan pick' : w ? (useCam ? 'scan linking' : 'scan linking only') : 'scan'}>
        {w && !useCam ? null : !useCam && line && !pick ? <div class="pad">
          <p>{unit > 1 ? `Hur många paket? ${unit} styck i varje.` : 'Hur många är det?'}</p>
          <output aria-live="polite">{fmtInt(Number(many))}</output>
          <div class="keys">{['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button type="button" key={d} onClick={() => press(d)}>{d}</button>)}
            <button type="button" class="alt" onClick={camera}>Kamera</button><button type="button" onClick={() => press('0')}>0</button><button type="button" class="alt" aria-label="Sudda en siffra" onClick={() => press('back')}>Sudda</button></div>
        </div> : <div class="cam">
          {useCam && <video ref={video} playsInline muted aria-label="Kamerabild" />}
          {cam && !w && <span class="frame" />}
          {cam?.torch && !w && <button type="button" class={light ? 'btn torch on' : 'btn torch'} aria-pressed={light} onClick={() => { void cam.torch!(!light).then(() => setLight(!light), () => toast('Lampan gick inte att tända.', { bad: true })) }}>Lampa</button>}
          {!useCam ? <div class="cam-err"><p>{hits.length ? 'Skanna vidare med handskannern.' : 'Skanna med handskannern.'}</p><button type="button" class="btn" onClick={camera}>Använd kameran</button></div>
            : err ? <div class="cam-err"><p>{err}</p><button type="button" class="btn" onClick={() => setTries((n) => n + 1)}>Försök igen</button></div>
              : !cam ? <p class="cam-err">Startar kameran …</p>
                : w && <p class="cam-err rest">Kameran väntar medan du kopplar koden.</p>}
        </div>}
        <div class="scan-side">
          {!pick && <div class="seg" role="radiogroup" aria-label="Var räknar du?">
            {PLACES.map((p) => <button type="button" key={p} role="radio" aria-checked={place === p} class={place === p ? 'on' : ''} onClick={() => setPlace(p)}>{p === 'lager' ? 'I lager' : 'I butiken'}</button>)}
          </div>}
          {!w && <form class="with-btn" onSubmit={(e) => { e.preventDefault(); send() }}>
            <input class="cell" type="text" inputMode="numeric" value={manual} placeholder="Eller skriv koden" aria-label="Skriv EAN" maxLength={40} onInput={(e) => setManual(e.currentTarget.value)} />
            <button class="btn" disabled={!manual.trim()}>OK</button>
          </form>}
          {w && !pick && <LinkEan key={w.code} w={w} last={top?.id} onLater={() => setLinking('')}
            onDone={(id, pcs, back) => { s.setWaiting({ code: w.code, lager: 0, butik: 0 }); setLinking(''); beep(true); count(id, { lager: w.lager * pcs, butik: w.butik * pcs }, pcs, () => { back(); s.setWaiting(w); setLinking(w.code) }, true) }} />}
          {!w && !pick && (line ? (
            <div class="hit" key={top.key}>
              <div class="hit-top"><Thumb src={line.row?.img ?? ''} name={line.name} size={56} /><div><b>{line.name}</b><span>Art.nr {line.sku || '–'}</span></div><em>{runs[0].add.lager && runs[0].add.butik ? <small>{addText(runs[0].add)}</small> : signed(Math.max(here, 0))}</em></div>
              <div class="stepper"><label>Antal {WHERE[field]} nu</label><div>
                <button type="button" disabled={!line[field]} onClick={() => step(-1)} aria-label="Minska"><Icon n="minus" /></button>
                <Cell key={field} id={line.id} name={line.name} col={field} value={line[field]} onScan={(c) => codeRef.current(c, 'hand')} onEdited={() => editedRef.current()} />
                <button type="button" onClick={() => step(1)} aria-label="Öka"><Icon n="plus" /></button></div></div>
              <button type="button" class="btn" onClick={undo}><Icon n="undo" s={18} />{top.linked ? 'Fel artikel, koppla om' : 'Ångra senaste skanningen'}</button>
            </div>
          ) : <p class="hint">Rikta kameran mot streckkoden eller använd en handskanner. Varje skanning lägger till 1 styck, eller hela paketet om det är paketets EAN. Har du många likadana skannar du en, skriver antalet och skannar nästa vara direkt.</p>)}
          {!pick && !w && runs.length > 1 && <ol class="hits">{runs.slice(1, 6).map((h) => <li key={h.key}><span>{s.line(h.id)?.name}</span><em>{addText(h.add)}</em></li>)}</ol>}
          {!pick && !w && s.waiting.length > 0 && <div class="waiting"><h3>Koder som väntar på en artikel ({s.waiting.length})</h3><ul class="wait-list">{s.waiting.map((x) => (
            <li key={x.code}><button type="button" class="btn small" onClick={() => openWaiting(x.code)}>{x.code}{x.lager + x.butik > 1 && ` × ${x.lager + x.butik}`}</button>
              <button type="button" class="ibtn" aria-label={`Ta bort ${x.code}`} onClick={() => { s.setWaiting({ ...x, lager: 0, butik: 0 }); toast(`${x.code} är borttagen.`, { action: { label: 'Ångra', run: () => s.setWaiting(x) } }) }}><Icon n="close" s={16} /></button></li>))}</ul></div>}
        </div>
      </div>
    </Sheet>
  )
}

/** The first time a code is seen: one tap on the right article links it and counts it. */
function LinkEan({ w, last, onDone, onLater }: { w: Waiting; last?: number; onDone: (id: number, pcs: number, undo: () => void) => void; onLater: () => void }) {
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
  const link = (id: number, isNew = false) => once(async () => {
    if (!pcs) { sizeRef.current?.focus(); return toast('Skriv först hur många styck som är i paketet.', { bad: true }) }
    const l = s.line(id)!, a = s.article(id)
    if (a[kind] && !(await confirmBox('Byta EAN?', <p>{l.name} har redan {a[kind]} som EAN för {kind === 'eanUnit' ? 'styck' : 'paket'}. Den ersätts med {code}.</p>, 'Byt'))) return
    const before = { [kind]: a[kind], packSize: a.packSize }
    const clash = s.setEan(id, kind, code)
    if (clash) return toast(`${code} hör redan till ${clash.name}. Inget räknades.`, { bad: true })
    if (kind === 'eanPack') s.patchArticle(id, { packSize: pcs })
    onDone(id, pcs, () => { if (isNew) void s.deleteOwn(id); else s.patchArticle(id, before) })
  })
  const own = () => {
    const name = q.trim()
    if (!name) return
    if (!pcs) return void link(0)
    void link(s.saveOwn({ name, sku: '' }), true)
  }
  const times = PLACES.filter((p) => w[p]).map((p) => `${pl(w[p], 'gång', 'gånger')} ${WHERE[p]}`).join(' och ')
  return (
    <div class="link">
      <p class="note"><b>{code}</b> är ny, skannad {times}. Tryck på artikeln den hör till, så räknas den och känns igen nästa gång.{looksLikeEan(w.code) && !eanOk(w.code) && ' Kontrollsiffran stämmer inte, så skanna gärna en gång till för säkerhets skull.'}{!eanOk(code) && ' Kontrollsiffran stämmer inte, så skanna gärna en gång till.'}</p>
      <div class="link-kind">
        <div class="seg" role="radiogroup" aria-label="Vad gäller koden?">
          <button type="button" role="radio" aria-checked={kind === 'eanUnit'} class={kind === 'eanUnit' ? 'on' : ''} onClick={() => setKind('eanUnit')}>Styck</button>
          <button type="button" role="radio" aria-checked={kind === 'eanPack'} class={kind === 'eanPack' ? 'on' : ''} onClick={() => { setKind('eanPack'); setTimeout(() => sizeRef.current?.focus(), 0) }}>Paket</button>
        </div>
        {kind === 'eanPack' && <label>med<input ref={sizeRef} class="cell" type="text" inputMode="numeric" maxLength={40} value={size} aria-label="Antal styck i paketet" aria-invalid={(!!size && !pcs) || undefined} onInput={(e) => setSize(e.currentTarget.value)} />styck</label>}
      </div>
      <input class="cell" type="search" value={q} autofocus={!guess.length} placeholder="Sök namn eller art.nr" aria-label="Sök artikel att koppla till" enterKeyHint="search" onInput={(e) => setQ(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && q && found.length === 1) void link(found[0].id)
        }} />
      <ul class="pick-list" aria-label={q ? 'Träffar' : 'Troliga artiklar'}>{found.map((l) => <li key={l.id}><button type="button" onClick={() => link(l.id)}><Thumb src={l.row?.img ?? ''} name={l.name} size={36} /><b>{l.name}</b><span>{l[kind] ? 'har EAN' : l.sku}</span></button></li>)}
        {q.trim() && !found.length && <li><p class="hint">Ingen artikel matchar.</p><button type="button" class="btn" onClick={own}><Icon n="plus" s={18} />Lägg till ”{q.trim().slice(0, 40)}” som egen artikel</button></li>}
        {!q.trim() && !found.length && <li><p class="hint">Skriv några bokstäver i namnet eller art.nr, så visas artiklarna här. Efter några kopplingar föreslår appen själv den troligaste.</p></li>}</ul>
      <div class="row-btns"><button type="button" class="btn" onClick={onLater}>Koppla senare</button></div>
    </div>
  )
}
