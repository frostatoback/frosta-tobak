import { useMemo, useState } from 'preact/hooks'
import { fmtInt, fmtMoney, fold, pl } from '../lib/num.ts'
import { HIDDEN_WITHOUT_TWIN } from '../lib/catalog.ts'
import { totals, useStore } from '../lib/store.ts'
import type { CatRow } from '../lib/types.ts'
import { confirmBox, Icon, Thumb, toast, when } from './kit.tsx'
import { sync, syncState } from './sync.ts'

export function ShopView({ onOpen }: { onOpen: (id: number) => void }) {
  const s = useStore()
  const st = syncState()
  const [q, setQ] = useState('')
  const [why, setWhy] = useState('')
  const [max, setMax] = useState(60)
  const out = useMemo(() => s.excludedRows(), [s.listV, s.active, s.inv?.lockedAt])
  // The shop counts products; a collection product with 20 flavours is one product but 20 lines here.
  const products = (l: CatRow[]) => new Set(l.map((r) => r.parentSku ?? r.sku)).size
  const reasons = useMemo(() => {
    const m = new Map<string, CatRow[]>()
    for (const x of out) if (x.r.id > 0) m.set(x.why, [...(m.get(x.why) ?? []), x.r])
    const order = s.settings.excluded.map((id) => s.catName(id))
    const rank = (r: string) => { const i = order.indexOf(r); return i < 0 ? 99 : i }
    return [...m].sort((a, b) => rank(a[0]) - rank(b[0]))
  }, [out])
  const inList = [...s.rows.values()].filter((r) => !s.reason(r))
  const fromShop = inList.filter((r) => r.id > 0), own = inList.length - fromShop.length
  const all = products([...s.rows.values()].filter((r) => r.id > 0))
  const twinless = fromShop.filter((r) => r.hidden && HIDDEN_WITHOUT_TWIN.has(r.parentSku ?? r.sku)).length
  const words = fold(q).split(/\s+/).filter(Boolean)
  const shown = out.filter((x) => (!why || x.why === why) && words.every((w) => fold(`${x.r.name} ${x.r.sku}`).includes(w)))
  const rep = s.report
  const roots = s.cats.filter((c) => !s.settings.excluded.includes(c.id)).sort((a, b) => a.name.localeCompare(b.name, 'sv', { numeric: true }))
  return (
    <div class="page">
      <section class="panel hero">
        <div><h1>vapespecialisten.se</h1>
          <p>{st.busy ? st.text : rep ? `Artiklarna hämtades ${when(rep.at)}.` : 'Inte hämtad än.'} Dina antal, priser och EAN ändras aldrig av en hämtning.</p>
          {st.busy && <progress max={st.total} value={st.done} aria-label="Hämtar" />}
          {!st.busy && st.error && <p class="err">{st.error}</p>}</div>
        <button type="button" class="btn primary" disabled={st.busy} onClick={() => sync(true)}><Icon n="sync" s={18} />{st.busy ? 'Hämtar …' : 'Hämta från butiken'}</button>
      </section>
      {s.locked && <p class="note">Den öppna inventeringen är låst och påverkas inte av ändringar här.</p>}
      <div class="cols">
        <section class="panel">
          <h2>Så blir butiken till listan</h2>
          <table class="ledger"><tbody>
            <tr><th>Produkter i butiken</th><td>{fmtInt(all)}</td></tr>
            {reasons.map(([r, l]) => <tr class="minus" key={r}><th><button type="button" onClick={() => { setWhy(r); setQ('') }}>({r === 'Dold dubblett' ? 'Dolda dubbletter' : r})</button></th><td>−{fmtInt(products(l))}</td></tr>)}
            <tr class="line"><th>Produkter i listan</th><td>{fmtInt(products(fromShop))}</td></tr>
            <tr><th>Fler rader för smaker och varianter</th><td>+{fmtInt(fromShop.length - products(fromShop))}</td></tr>
            {own > 0 && <tr><th>Egna artiklar</th><td>+{fmtInt(own)}</td></tr>}
            <tr class="line"><th>Rader i inventeringslistan</th><td>{fmtInt(inList.length)}</td></tr>
          </tbody></table>
          <p class="hint">Dolda dubbletter är gamla samlingsprodukter vars smaker redan finns som egna artiklar. De hålls utanför så att inget räknas två gånger.{twinless > 0 && ` ${fmtInt(twinless)} dolda varianter saknar egen artikel och är därför med i listan.`}</p>
          <h3>Kategorier som inte ingår</h3>
          <div class="chips">{s.settings.excluded.map((id) => <button type="button" key={id} aria-label={`Ta med ${s.catName(id)} igen`} onClick={() => {
            const before = s.settings.excluded
            s.patchSettings({ excluded: before.filter((x) => x !== id) })
            toast(`${s.catName(id)} är med i listan.`, { action: { label: 'Ångra', run: () => s.patchSettings({ excluded: before }) } })
          }}>({s.catName(id)}) <Icon n="close" s={14} /></button>)}</div>
          <select value="" aria-label="Undanta en kategori till" onChange={async (e) => {
            const id = Number(e.currentTarget.value)
            e.currentTarget.value = ''
            if (!id) return
            const hit = s.stockIn(id)
            if (hit.length && !(await confirmBox(`Undanta ${s.catName(id)}?`, <p>{pl(hit.length, 'räknad artikel', 'räknade artiklar')} i kategorin faller ur listan. Summan minskar med {fmtMoney(totals(hit).sum)} kr. Antalen sparas och kommer tillbaka om du tar med kategorin igen.</p>, 'Undanta kategorin', true))) return
            const before = s.settings.excluded
            s.patchSettings({ excluded: [...before, id] })
            toast(`${s.catName(id)} ingår inte längre.`, { action: { label: 'Ångra', run: () => s.patchSettings({ excluded: before }) } })
          }}><option value="">Undanta en kategori till …</option>{roots.map((c) => <option key={c.id} value={c.id}>{c.parent ? `${s.catName(c.parent)} › ` : ''}{c.name} ({c.count})</option>)}</select>
          {rep && <Report />}
        </section>
        <section class="panel">
          <h2>Artiklar som inte ingår</h2>
          <div class="tools inline">
            <label class="search"><Icon n="search" s={18} /><input type="search" value={q} placeholder="Sök bland dem" aria-label="Sök bland undantagna" onInput={(e) => { setQ(e.currentTarget.value); setMax(60) }} /></label>
            <select value={why} onChange={(e) => { setWhy(e.currentTarget.value); setMax(60) }} aria-label="Orsak"><option value="">Alla orsaker</option>{reasons.map(([r]) => <option key={r} value={r}>{r}</option>)}</select>
          </div>
          <ul class="outs">
            {shown.slice(0, max).map(({ r, why: w }) => (
              <li key={r.id}><button type="button" class="c-name" onClick={() => onOpen(r.id)}><Thumb src={r.img} name={r.name} size={36} /><span><b>{r.name}</b><i>{r.sku} · ({w})</i></span></button>
                <button type="button" class="btn small" onClick={() => { const b = s.article(r.id).include; s.include(r.id); toast(`${r.name} är med i listan.`, { action: { label: 'Ångra', run: () => s.patchArticle(r.id, { include: b }) } }) }} disabled={s.locked}>Ta med</button></li>
            ))}
          </ul>
          {!shown.length && <p class="hint">Inga artiklar här.</p>}
          {shown.length > max && <button type="button" class="btn" onClick={() => setMax(max + 200)}>Visa fler ({fmtInt(shown.length - max)} till)</button>}
        </section>
      </div>
    </div>
  )
}

function Report() {
  const { report: r } = useStore()
  if (!r) return null
  const list = ([['countedOut', 'Räknade artiklar som föll ur listan'], ['added', 'Nya artiklar'], ['gone', 'Borttagna i butiken'], ['renamed', 'Ändrade namn eller art.nr']] as const).filter(([k]) => r[k].length)
  return (
    <div class="report"><h3>Senaste hämtningen</h3>
      {!list.length && <p class="hint">Inga ändringar i sortimentet.</p>}
      {list.map(([k, label]) => <details key={k} open={k === 'countedOut'} class={k === 'countedOut' ? 'warned' : ''}><summary>{label} ({fmtInt(r[k].length)})</summary><ul>{r[k].slice(0, 300).map((x) => <li key={x}>{x}</li>)}</ul></details>)}
      {r.enriched && <p class="hint">Från WooCommerce fylldes {pl(r.enriched.cost, 'inköpspris', 'inköpspriser')} och {fmtInt(r.enriched.ean)} EAN i. {fmtInt(r.enriched.qty)} artiklar har saldo på sajten.</p>}
    </div>
  )
}
