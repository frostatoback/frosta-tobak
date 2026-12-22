import type { ComponentChildren } from 'preact'
import { useRef, useState } from 'preact/hooks'
import { docName, makePdf, makeXlsx, pickLines } from '../lib/exporters.ts'
import { FIELD_LABEL, planImport, runImport, type Field, type ImportPlan } from '../lib/importer.ts'
import { fmtInt, fmtMoney, isoDate, missingCost, pl } from '../lib/num.ts'
import { native } from '../lib/shop.ts'
import { checkBackup, totals, useStore } from '../lib/store.ts'
import { confirmBox, Icon, Sheet, toast, useOnce, when } from './kit.tsx'

type Ready = { blob: Blob; name: string; uri?: string }
const b64 = async (b: Blob) => new Promise<string>((ok, no) => {
  const r = new FileReader()
  r.onload = () => ok(String(r.result).split(',')[1] ?? '')
  r.onerror = () => no(r.error)
  r.readAsDataURL(b)
})
const size = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1000))} kB`)

export function FilesView() {
  const s = useStore()
  const [only, setOnly] = useState(true)
  const [busy, setBusy] = useState('')
  const [ready, setReady] = useState<Ready | null>(null)
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  const inImport = useRef<HTMLInputElement>(null), inBackup = useRef<HTMLInputElement>(null)
  const lines = pickLines(s.lines(), only), t = totals(lines)

  const make = async (what: string, name: string, f: () => Promise<Blob>) => {
    if (busy) return
    setBusy(what)
    await new Promise((r) => setTimeout(r, 40))
    try {
      const blob = await f(), n = native()
      const r: Ready = { blob, name }
      if (n) r.uri = n.saveFile(name, blob.type, await b64(blob)) || undefined
      if (n && !r.uri) throw new Error('Filen gick inte att spara. Tillåt att appen sparar filer om plattan frågar, kontrollera att det finns ledigt utrymme och försök igen.')
      setReady(r)
      return true
    } catch (e) { toast(e instanceof Error ? e.message : 'Filen gick inte att skapa.', { bad: true }); return false } finally { setBusy('') }
  }
  const doc = () => ({ inv: s.inv, excluded: s.excludedNames(), lines, onlyStock: only })
  const backup = async () => {
    const ok = await make('backup', `Säkerhetskopia inventering ${isoDate()}.json`, async () => new Blob([JSON.stringify(await s.backup())], { type: 'application/json' }))
    if (ok) s.markBackup()
  }
  const file = (el: HTMLInputElement) => { const f = el.files?.[0]; el.value = ''; return f }
  const onImport = async (f?: File) => {
    if (!f) return
    setBusy('import')
    try { setPlan(await planImport(f, s)) } catch (e) { toast(e instanceof Error ? e.message : 'Filen gick inte att läsa.', { bad: true }) } finally { setBusy('') }
  }
  const onRestore = async (f?: File) => {
    if (!f) return
    try {
      let raw: unknown
      try { raw = JSON.parse(await f.text()) } catch { raw = null }
      const b = checkBackup(raw)
      const ok = await confirmBox('Återställ säkerhetskopian?', <p>Allt på den här plattan ersätts med kopian från {when(b.at)}, med {pl(b.inventories.length, 'inventering', 'inventeringar')} och {pl(b.counts.length, 'räknad rad', 'räknade rader')}.</p>, 'Ersätt allt', true)
      if (!ok) return
      await s.restore(b)
      toast('Säkerhetskopian är återställd.')
    } catch (e) { toast(e instanceof Error ? e.message : 'Filen gick inte att läsa.', { bad: true }) }
  }
  const card = (title: string, body: ComponentChildren, act: ComponentChildren) => <section class="panel"><h2>{title}</h2>{body}<div class="row-btns">{act}</div></section>
  return (
    <div class="page">
      <div class="cols three">
        {card('Inventeringslista till bokslutet', <>
          <p>Bokslut {s.inv.closing || 'utan datum'}{s.inv.bilaga && `, bilaga ${s.inv.bilaga}`}. {pl(lines.length, 'rad', 'rader')}, summa <b>{fmtMoney(t.sum)} kr</b>.</p>
          {(!s.inv.madeBy || !s.inv.attestedBy || !s.inv.bilaga || !s.inv.closing || !s.inv.madeDate) && <p class="note">Fyll i {[!s.inv.closing && 'bokslutsdatum', !s.inv.bilaga && 'bilaga nummer', !s.inv.madeBy && 'upprättat av', !s.inv.attestedBy && 'bestyrks av', !s.inv.madeDate && 'upprättat datum'].filter(Boolean).join(', ')} så kommer det med i filen.</p>}
          {t.noCost > 0 && <p class="err">{missingCost(t.noCost)} och ingår inte i summan.</p>}
          {s.waiting.length > 0 && <p class="err">{pl(s.waiting.length, 'skannad kod är inte kopplad', 'skannade koder är inte kopplade')} till någon artikel och kommer inte med i filen. Du hittar {s.waiting.length === 1 ? 'den' : 'dem'} under Skanna.</p>}
          <fieldset class="radios">
            <label><input type="radio" name="scope" checked={only} onChange={() => setOnly(true)} />Bara artiklar med antal ({fmtInt(pickLines(s.lines(), true).length)})</label>
            <label><input type="radio" name="scope" checked={!only} onChange={() => setOnly(false)} />Alla artiklar ({fmtInt(s.lines().length)})</label>
          </fieldset></>, <>
          <button type="button" class="btn primary" disabled={!!busy || !lines.length} onClick={() => make('pdf', docName(s.inv, 'pdf'), () => makePdf(doc()))}><Icon n="file" s={18} />{busy === 'pdf' ? 'Skapar PDF …' : 'Skapa PDF'}</button>
          <button type="button" class="btn" disabled={!!busy || !lines.length} onClick={() => make('xlsx', docName(s.inv, 'xlsx'), () => makeXlsx(doc()))}><Icon n="file" s={18} />{busy === 'xlsx' ? 'Skapar Excel …' : 'Skapa Excel'}</button></>)}
        {card('Fyll i från Excel eller CSV', <>
          <p>Läser inköpspris, EAN och antal från en prislista. Raderna matchas på Art.nr.</p>
          <p class="hint">Enklast: skapa Excel med alla artiklar, fyll i kolumnerna på en dator och läs in samma fil här.</p></>,
          <button type="button" class="btn" disabled={!!busy || s.locked} onClick={() => inImport.current!.click()}>{busy === 'import' ? 'Läser filen …' : 'Välj fil'}</button>)}
        {card('Säkerhetskopia', <>
          <p>Allt du matar in ligger på den här plattan. Tas appen bort försvinner det, så spara en kopia på en annan plats efter varje räkning.</p>
          <p class={s.lastBackup ? 'hint' : 'note'}>{s.lastBackup ? `Senaste kopian ${when(s.lastBackup)}.` : 'Ingen kopia är sparad än.'}</p></>, <>
          <button type="button" class="btn" disabled={!!busy} onClick={backup}>{busy === 'backup' ? 'Sparar …' : 'Spara säkerhetskopia'}</button>
          <button type="button" class="btn quiet" disabled={!!busy} onClick={() => inBackup.current!.click()}>Återställ från fil</button></>)}
      </div>
      <input ref={inImport} type="file" hidden accept=".xlsx,.csv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => onImport(file(e.currentTarget))} />
      <input ref={inBackup} type="file" hidden accept=".json,application/json" onChange={(e) => onRestore(file(e.currentTarget))} />
      {ready && <ReadyBox r={ready} onClose={() => setReady(null)} />}
      {plan && <PlanBox plan={plan} onClose={() => setPlan(null)} />}
    </div>
  )
}

function ReadyBox({ r, onClose }: { r: Ready; onClose: () => void }) {
  const n = native()
  const f = new File([r.blob], r.name, { type: r.blob.type })
  const canShare = !n && !!navigator.canShare?.({ files: [f] })
  const download = () => {
    const a = document.createElement('a'), u = URL.createObjectURL(r.blob)
    a.href = u; a.download = r.name; a.click()
    setTimeout(() => URL.revokeObjectURL(u), 60_000)
  }
  const share = () => navigator.share({ files: [f], title: r.name }).catch((e: Error) => { if (e.name !== 'AbortError') { toast('Delning gick inte. Filen laddas ner i stället.'); download() } })
  return (
    <Sheet title="Filen är klar" onClose={onClose} foot={n && r.uri ? <>
      <button type="button" class="btn" onClick={() => n.shareFile(r.uri!, r.blob.type)}><Icon n="share" s={18} />Dela</button>
      <button type="button" class="btn primary" onClick={() => n.openFile(r.uri!, r.blob.type)}>Öppna</button></> : <>
      <button type="button" class={canShare ? 'btn' : 'btn primary'} onClick={download}>Ladda ner</button>
      {canShare && <button type="button" class="btn primary" onClick={share}><Icon n="share" s={18} />Dela eller spara</button>}</>}>
      <p class="filecard"><Icon n="file" s={28} /><span><b>{r.name}</b><br /><small>{size(r.blob.size)}{n && ' · sparad i mappen Hämtade filer'}</small></span></p>
    </Sheet>
  )
}

function PlanBox({ plan, onClose }: { plan: ImportPlan; onClose: () => void }) {
  const s = useStore()
  const [on, setOn] = useState(() => new Set<Field>(plan.fields.filter((f) => plan.stats[f].set)))
  const [replace, setReplace] = useState(true)
  const n = plan.fields.filter((f) => on.has(f)).reduce((x, f) => x + plan.stats[f].set - (replace ? 0 : plan.stats[f].replace), 0)
  const once = useOnce()
  const run = () => once(async () => {
    const r = await runImport(plan, on, replace, s)
    toast(`${pl(r.values, 'värde inläst', 'värden inlästa')} på ${pl(r.articles, 'artikel', 'artiklar')}.`)
    onClose()
  })
  return (
    <Sheet title="Läs in från filen" onClose={onClose} foot={<><button type="button" class="btn" onClick={onClose}>Avbryt</button><button type="button" class="btn primary" disabled={!n} onClick={run}>Läs in {pl(n, 'värde', 'värden')}</button></>}>
      <p>{pl(plan.matched, 'artikel', 'artiklar')} i filen matchar listan.</p>
      {plan.twice.length > 0 && <p class="note">{plan.twice.length === 1 ? 'En artikel' : `${fmtInt(plan.twice.length)} artiklar`} står på flera rader med olika värden: {plan.twice.slice(0, 12).join(', ')}{plan.twice.length > 12 && ' …'}. Den sista raden gäller. Antalen läggs inte ihop.</p>}
      <fieldset class="radios">{plan.fields.map((f) => { const x = plan.stats[f]; return (
        <label key={f}><input type="checkbox" disabled={!x.set} checked={on.has(f)} onChange={() => { const c = new Set(on); if (c.has(f)) c.delete(f); else c.add(f); setOn(c) }} />{FIELD_LABEL[f]}: {x.set ? `${pl(x.set, 'nytt värde', 'nya värden')}${x.replace ? `, varav ${fmtInt(x.replace)} ersätter` : ''}` : 'inget nytt'}</label>) })}
        {plan.fields.some((f) => plan.stats[f].replace) && <label class="sep"><input type="checkbox" checked={replace} onChange={() => setReplace(!replace)} />Ersätt värden som redan är ifyllda</label>}
      </fieldset>
      {plan.unknown.length > 0 && <details><summary>{plan.unknown.length === 1 ? '1 rad' : `${fmtInt(plan.unknown.length)} rader`} känns inte igen och hoppas över</summary><p class="hint">{plan.unknown.slice(0, 60).join(', ')}{plan.unknown.length > 60 && ' …'}</p></details>}
      {plan.bad.length > 0 && <details open><summary class="err">{plan.bad.length === 1 ? '1 värde är ogiltigt eller upptaget' : `${fmtInt(plan.bad.length)} värden är ogiltiga eller upptagna`} och hoppas över</summary><ul>{plan.bad.slice(0, 40).map((x, i) => <li key={i}>{x}</li>)}</ul></details>}
    </Sheet>
  )
}
