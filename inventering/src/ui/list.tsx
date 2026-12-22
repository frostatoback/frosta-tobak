import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { fmtInt, fmtMoney, fold, looksLikeEan, missingCost, parseMoney, pl } from '../lib/num.ts'
import { byGroup, isCounted, lineQty, lineTotal, OWN_GROUP, totals, useStore } from '../lib/store.ts'
import type { Inventory, Line } from '../lib/types.ts'
import { getWaiting, setWaiting } from '../lib/waiting.ts'
import { Cell, type Col } from './cell.tsx'
import { confirmBox, Icon, Sheet, Thumb, toast, useOnce, when } from './kit.tsx'

const FILTERS = {
  alla: ['Alla artiklar', () => true],
  kvar: ['Inte räknade', (l: Line) => !isCounted(l)],
  raknade: ['Räknade', isCounted],
  saldo: ['Med antal', (l: Line) => lineQty(l) > 0],
  prisfel: ['Räknade utan inköpspris', (l: Line) => lineQty(l) > 0 && l.cost == null],
  pris: ['Saknar inköpspris', (l: Line) => l.cost == null],
  ean: ['Saknar EAN', (l: Line) => !l.eanUnit && !l.eanPack],
  borta: ['Borttagna i butiken', (l: Line) => !!l.row?.gone],
} as const satisfies Record<string, readonly [string, (l: Line) => boolean]>
type FilterKey = keyof typeof FILTERS
const SORTS = { grupp: 'Varugrupp', namn: 'Namn', sku: 'Art.nr', summa: 'Högst värde' }
type SortKey = keyof typeof SORTS

export const listJoin = (a: string[]) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} och ${a[a.length - 1]}`)

export function ListView({ onOpen, onScan }: { onOpen: (id: number) => void; onScan: (code?: string) => void }) {
  const s = useStore()
  const [q, setQ] = useState('')
  const [group, setGroup] = useState('')
  const [sub, setSub] = useState('')
  const [filter, setFilter] = useState<FilterKey>('alla')
  const [sort, setSort] = useState<SortKey>('grupp')
  const [dlg, setDlg] = useState<'' | 'bulk' | 'own' | 'invs'>('')
  const lines = s.lines()
  const t = totals(lines)

  // The selection is fixed until a filter changes, so a row never disappears while someone is typing in it.
  const ids = useMemo(() => {
    const words = fold(q).split(/\s+/).filter(Boolean)
    const test = FILTERS[filter][1]
    const out = s.lines().filter((l) => {
      if (group && l.group !== group) return false
      if (sub && l.sub !== sub) return false
      if (!test(l)) return false
      if (!words.length) return true
      const hay = fold(`${l.name} ${l.sku} ${l.sub} ${l.eanUnit} ${l.eanPack}`)
      return words.every((w) => hay.includes(w))
    })
    if (sort === 'namn') out.sort((a, b) => a.name.localeCompare(b.name, 'sv', { numeric: true }))
    if (sort === 'sku') out.sort((a, b) => a.sku.localeCompare(b.sku, 'sv', { numeric: true }))
    if (sort === 'summa') out.sort((a, b) => (lineTotal(b) ?? -1) - (lineTotal(a) ?? -1))
    return out.map((l) => l.id)
  }, [q, group, sub, filter, sort, s.listV, s.active])

  const groups = useMemo(() => {
    const m = new Map<string, Map<string, number>>()
    for (const l of lines) {
      const g = m.get(l.group) ?? new Map<string, number>()
      g.set(l.sub, (g.get(l.sub) ?? 0) + 1)
      m.set(l.group, g)
    }
    return [...m].sort((a, b) => byGroup(a[0], b[0])).map(([name, subs]) => ({
      name, n: [...subs.values()].reduce((x, y) => x + y, 0), subs: [...subs].filter(([x]) => x).sort((a, b) => a[0].localeCompare(b[0], 'sv', { numeric: true })),
    }))
  }, [s.listV, s.active])
  const done = new Map<string, number>()
  for (const l of lines) if (isCounted(l)) done.set(l.group, (done.get(l.group) ?? 0) + 1)
  useEffect(() => { if (group && !groups.some((g) => g.name === group)) { setGroup(''); setSub('') } }, [groups])

  const pick = (g: string, x = '') => { setGroup(g); setSub(x) }
  const reset = () => { setQ(''); pick(''); setFilter('alla') }
  const cur = groups.find((g) => g.name === group)

  return (
    <div class="list-view">
      <DocHead onInvs={() => setDlg('invs')} />
      <div class="tools">
        <label class="search"><Icon n="search" s={18} />
          <input type="search" value={q} placeholder="Sök namn, art.nr eller EAN" aria-label="Sök artikel" enterKeyHint="search"
            onInput={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              const v = e.currentTarget.value.trim()
              if (looksLikeEan(v) && !s.locked) { setQ(''); onScan(v) } else e.currentTarget.blur()
            }} />
          {q && <button type="button" class="clear" onClick={() => setQ('')} aria-label="Rensa sökning"><Icon n="close" s={16} /></button>}
        </label>
        <select class="only-narrow" value={group} onChange={(e) => pick(e.currentTarget.value)} aria-label="Varugrupp">
          <option value="">Alla varugrupper</option>
          {groups.map((g) => <option key={g.name} value={g.name}>{g.name} ({g.n})</option>)}
        </select>
        {cur && cur.subs.length > 1 && (
          <select class="only-narrow" value={sub} onChange={(e) => setSub(e.currentTarget.value)} aria-label="Undergrupp">
            <option value="">Alla i {cur.name}</option>
            {cur.subs.map(([x, n]) => <option key={x} value={x}>{x} ({n})</option>)}
          </select>
        )}
        <select value={filter} onChange={(e) => setFilter(e.currentTarget.value as FilterKey)} aria-label="Visa">
          {Object.entries(FILTERS).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <select value={sort} onChange={(e) => setSort(e.currentTarget.value as SortKey)} aria-label="Sortera">
          {Object.entries(SORTS).map(([k, label]) => <option key={k} value={k}>{`Sortera: ${label}`}</option>)}
        </select>
        <button type="button" class="btn" disabled={s.locked || !ids.length} onClick={() => setDlg('bulk')}>Pris på urvalet</button>
        <button type="button" class="btn" disabled={s.locked} onClick={() => setDlg('own')}><Icon n="plus" s={18} />Egen artikel</button>
      </div>
      <div class="split">
        <nav class="rail" aria-label="Varugrupper">
          <button type="button" class={group ? '' : 'on'} onClick={() => pick('')}><span>Alla varugrupper</span><em>{fmtInt(t.counted)}/{fmtInt(t.n)}</em></button>
          {groups.map((g) => (
            <div key={g.name}>
              <button type="button" class={group === g.name && !sub ? 'on' : ''} aria-expanded={group === g.name} onClick={() => pick(g.name)}>
                <span>{g.name}</span><em class={done.get(g.name) === g.n ? 'full' : ''}>{fmtInt(done.get(g.name) ?? 0)}/{fmtInt(g.n)}</em>
              </button>
              {group === g.name && g.subs.length > 1 && <div class="subs">{g.subs.map(([x, n]) => (
                <button type="button" key={x} class={sub === x ? 'on' : ''} onClick={() => pick(g.name, x)}><span>{x}</span><em>{n}</em></button>
              ))}</div>}
            </div>
          ))}
        </nav>
        {ids.length
          ? <Table ids={ids} onOpen={onOpen} onScan={onScan} resetKey={`${q}|${group}|${sub}|${filter}|${sort}|${s.active}`} />
          : <div class="empty"><p>{lines.length ? 'Inga artiklar matchar urvalet.' : 'Listan är tom. Hämta artiklarna under Butiken.'}</p>{lines.length > 0 && <button type="button" class="btn" onClick={reset}>Visa alla artiklar</button>}</div>}
      </div>
      <footer class="sum">
        <div class="progress"><span>Räknade <b>{fmtInt(t.counted)}</b> av {fmtInt(t.n)}</span><progress max={t.n || 1} value={t.counted} aria-label="Räknade artiklar" /></div>
        <dl><div><dt>I lager</dt><dd>{fmtInt(t.lager)} st</dd></div><div><dt>I butiken</dt><dd>{fmtInt(t.butik)} st</dd></div></dl>
        {t.noCost > 0 && <button type="button" class="alert" onClick={() => { setQ(''); pick(''); setFilter('prisfel') }}><Icon n="warn" s={18} />{missingCost(t.noCost)}</button>}
        <div class="grand"><span>Summa</span><strong>{fmtMoney(t.sum)} kr</strong></div>
      </footer>
      {dlg === 'bulk' && <Bulk ids={ids} onClose={() => setDlg('')} />}
      {dlg === 'own' && <Own onClose={(id) => { setDlg(''); if (id) { reset(); setGroup(OWN_GROUP); onOpen(id) } }} />}
      {dlg === 'invs' && <Inventories onClose={() => setDlg('')} />}
    </div>
  )
}

function DocHead({ onInvs }: { onInvs: () => void }) {
  const s = useStore()
  const inv = s.inv
  const [more, setMore] = useState(false)
  const f = (k: keyof Inventory, label: string, type: 'text' | 'date' = 'text', ph = '') => (
    <label class={`f-${k}`}><span>{label}</span>
      <input type={type as 'text'} value={(inv[k] as string) ?? ''} placeholder={ph} disabled={s.locked} maxLength={type === 'text' ? 80 : undefined} autocomplete="off"
        onInput={(e) => s.patchInv({ [k]: e.currentTarget.value })} />
    </label>
  )
  return (
    <section class="doc">
      <div class="doc-title">
        <h1>Inventeringslista <small>(Ingår ej: {listJoin(s.excludedNames()) || 'inget undantaget'})</small></h1>
        <button type="button" class="btn small" onClick={onInvs}>{s.locked ? <><Icon n="lock" s={16} />Låst {when(inv.lockedAt!)}</> : 'Inventeringar'}</button>
      </div>
      <button type="button" class="doc-more" aria-expanded={more} onClick={() => setMore(!more)}><span>Bokslut <b>{inv.closing || 'utan datum'}</b>{inv.bilaga && <> · Bilaga <b>{inv.bilaga}</b></>}</span><em>{more ? 'Dölj uppgifter' : 'Visa uppgifter'}</em></button>
      <div class={more ? 'doc-fields open' : 'doc-fields'}>
        {f('closing', 'Bokslutsdatum', 'date')}{f('bilaga', 'Bilaga nummer', 'text', 'Nr')}{f('madeBy', 'Upprättat av', 'text', 'Namn')}{f('attestedBy', 'Bestyrks av', 'text', 'Namn')}{f('madeDate', 'Upprättat datum', 'date')}
      </div>
    </section>
  )
}

function Table({ ids, onOpen, onScan, resetKey }: { ids: number[]; onOpen: (id: number) => void; onScan: (code: string) => void; resetKey: string }) {
  const s = useStore()
  const box = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, h: 600, w: 1000 })
  const rowH = view.w >= 860 ? 54 : view.w >= 560 ? 104 : 124
  useLayoutEffect(() => {
    const el = box.current!
    const read = () => setView({ top: el.scrollTop, h: el.clientHeight, w: el.clientWidth })
    const ro = new ResizeObserver(read)
    ro.observe(el)
    el.addEventListener('scroll', read, { passive: true })
    read()
    return () => { ro.disconnect(); el.removeEventListener('scroll', read) }
  }, [])
  useLayoutEffect(() => { box.current!.scrollTop = 0 }, [resetKey])
  // Keep the same articles in view when the layout changes row height (rotation, keyboard).
  const prevH = useRef(rowH)
  useLayoutEffect(() => {
    if (prevH.current !== rowH) box.current!.scrollTop = (box.current!.scrollTop / prevH.current) * rowH
    prevH.current = rowH
  }, [rowH])

  const from = Math.max(0, Math.floor(view.top / rowH) - 6), to = Math.min(ids.length, Math.ceil((view.top + view.h) / rowH) + 6)
  const move = (i: number, c: Col, dir: 1 | -1) => {
    const n = i + dir, el = box.current!
    if (n < 0 || n >= ids.length) return (document.activeElement as HTMLElement | null)?.blur()
    const y = n * rowH
    if (y < el.scrollTop) el.scrollTop = y
    else if (y + rowH > el.scrollTop + el.clientHeight) el.scrollTop = y + rowH - el.clientHeight
    const go = (tries: number) => {
      const next = el.querySelector<HTMLInputElement>(`[data-r="${n}"][data-c="${c}"]`)
      if (next) next.focus({ preventScroll: true })
      else if (tries) requestAnimationFrame(() => go(tries - 1))
    }
    go(6)
  }
  const mode = view.w >= 860 ? 'wide' : view.w >= 560 ? 'mid' : 'slim'
  return (
    <div class={`table ${mode}`} role="table" aria-label="Artiklar" aria-rowcount={ids.length + 1}>
      <div class="thead" role="row">
        <span role="columnheader">Produktnamn</span><span role="columnheader">Art.nr</span><span role="columnheader">Antal i lager</span><span role="columnheader">Antal i butiken</span>
        <span role="columnheader">EAN paket</span><span role="columnheader">EAN st</span><span role="columnheader">Inköpspris</span><span role="columnheader">Totalt</span>
      </div>
      <div class="tbody" ref={box} tabIndex={-1}>
        <div style={{ height: `${ids.length * rowH}px`, position: 'relative' }}>
          {ids.slice(from, to).map((id, k) => {
            const l = s.line(id), i = from + k
            if (!l) return null
            const tot = lineTotal(l), counted = isCounted(l)
            const cell = (c: Exclude<Col, 'packSize'>) => <span role="cell" class={`c-${c}`} data-label={{ lager: 'Lager', butik: 'Butiken', eanPack: 'EAN paket', eanUnit: 'EAN st', cost: 'Inköpspris' }[c]}>
              <Cell id={id} name={l.name} col={c} value={l[c]} index={i} disabled={s.locked} onMove={(d) => move(i, c, d)} onScan={onScan} /></span>
            return (
              <div key={id} class={`row${counted ? ' counted' : ''}`} role="row" aria-rowindex={i + 2} style={{ transform: `translateY(${i * rowH}px)`, height: `${rowH}px` }}>
                <span role="cell" class="c-namecell"><button type="button" class="c-name" onClick={() => onOpen(id)}>
                  <Thumb src={l.row?.img ?? ''} name={l.name} size={38} />
                  <span><b>{l.name}</b>{l.row?.gone ? <i class="tag">Borttagen i butiken</i> : l.row?.hidden ? <i class="tag">Dold i butiken</i> : null}</span>
                </button></span>
                <span class="c-sku" role="cell">{l.sku}</span>
                {cell('lager')}{cell('butik')}{cell('eanPack')}{cell('eanUnit')}{cell('cost')}
                <span class="c-tot" role="cell" data-label="Totalt">{tot != null && counted ? fmtMoney(tot) : lineQty(l) > 0 ? <em>Pris saknas</em> : ''}</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function Bulk({ ids, onClose }: { ids: number[]; onClose: () => void }) {
  const s = useStore()
  const [txt, setTxt] = useState('')
  const missing = ids.filter((id) => s.line(id)?.cost == null)
  const [all, setAll] = useState(!missing.length)
  const target = all ? ids : missing
  const v = parseMoney(txt)
  const ok = typeof v === 'number' && target.length > 0
  const once = useOnce()
  const undo = async () => toast((await s.undoBulk()) ? 'De tidigare priserna är tillbaka.' : 'Inventeringen är låst. Lås upp den för att ångra priset.', { bad: s.locked })
  const run = () => once(async () => {
    if (!ok || !(await s.setCostMany(target, v))) return
    toast(`Inköpspris ${fmtMoney(v)} kr satt på ${pl(target.length, 'artikel', 'artiklar')}.`, { action: { label: 'Ångra', run: undo } })
    onClose()
  })
  const last = s.lastBulk
  return (
    <Sheet title="Inköpspris på hela urvalet" onClose={onClose} foot={<>
      <button type="button" class="btn" onClick={onClose}>Avbryt</button>
      <button type="button" class="btn primary" disabled={!ok} onClick={run}>Sätt pris på {pl(target.length, 'artikel', 'artiklar')}</button></>}>
      {last && <p class="note with-act"><span>Senast: {fmtMoney(last.cost)} kr på {pl(last.before.size, 'artikel', 'artiklar')}.</span><button type="button" class="btn" onClick={() => once(undo)}>Ångra det</button></p>}
      <p>Gäller {ids.length === 1 ? 'den artikel' : `de ${fmtInt(ids.length)} artiklar`} som visas i listan just nu. Välj varugrupp eller sök först för att träffa rätt.</p>
      <label class="field"><span>Inköpspris per styck, exklusive moms</span>
        <input type="text" inputMode="decimal" value={txt} autofocus onInput={(e) => setTxt(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && run()} placeholder="0,00" aria-invalid={v === undefined} /></label>
      {v === undefined && <p class="err">Skriv ett belopp, till exempel 32,50.</p>}
      <fieldset class="radios">
        <label><input type="radio" name="bulk" checked={!all} disabled={!missing.length} onChange={() => setAll(false)} />Bara de som saknar pris ({fmtInt(missing.length)})</label>
        <label><input type="radio" name="bulk" checked={all} onChange={() => setAll(true)} />Alla i urvalet, ersätt befintliga priser ({fmtInt(ids.length)})</label>
      </fieldset>
    </Sheet>
  )
}

function Own({ onClose }: { onClose: (id?: number) => void }) {
  const s = useStore()
  const [name, setName] = useState('')
  const [sku, setSku] = useState('')
  const clash = sku.trim() && [...s.rows.values()].find((r) => r.sku === sku.trim())
  const saved = useRef(false)
  const save = () => {
    if (!name.trim() || clash || saved.current) return
    saved.current = true
    onClose(s.saveOwn({ name: name.trim(), sku: sku.trim() }))
  }
  return (
    <Sheet title="Lägg till egen artikel" onClose={() => onClose()} foot={<>
      <button type="button" class="btn" onClick={() => onClose()}>Avbryt</button>
      <button type="button" class="btn primary" disabled={!name.trim() || !!clash} onClick={save}>Lägg till</button></>}>
      <p>För varor som finns i hyllan men inte på vapespecialisten.se. Synkningen rör dem aldrig.</p>
      <label class="field"><span>Produktnamn</span><input type="text" value={name} maxLength={160} autofocus onInput={(e) => setName(e.currentTarget.value)} /></label>
      <label class="field"><span>Art.nr (frivilligt)</span><input type="text" value={sku} maxLength={40} onInput={(e) => setSku(e.currentTarget.value)} /></label>
      {clash && <p class="err">Art.nr {clash.sku} används redan av {clash.name}.</p>}
    </Sheet>
  )
}

function Inventories({ onClose }: { onClose: () => void }) {
  const s = useStore()
  const once = useOnce()
  const t = totals(s.lines())
  const unlock = async () => {
    const now = totals(s.liveLines())
    if (await confirmBox('Lås upp inventeringen?', <>
      <p>Listan går att ändra igen och följer butikens nuvarande artiklar och de priser som gäller nu. Den frysta listan försvinner, så skapa en PDF först om du behöver den.</p>
      {now.sum !== t.sum || now.n !== t.n
        ? <p class="note">Priser eller artiklar har ändrats sedan den låstes. Summan går från {fmtMoney(t.sum)} kr till <b>{fmtMoney(now.sum)} kr</b>.</p>
        : <p>Summan är fortfarande {fmtMoney(t.sum)} kr.</p>}</>, 'Lås upp', now.sum !== t.sum)) s.unlock()
  }
  const wait = getWaiting(s.active).length
  const lock = async () => {
    const ok = await confirmBox('Lås inventeringen?', <>
      <p>Listan fryses med dagens namn, priser och antal. Den ändras inte även om butiken eller priserna ändras senare.</p>
      <ul>
        <li>{fmtInt(t.counted)} av {fmtInt(t.n)} artiklar är räknade. De andra tas med som 0.</li>
        {t.noCost > 0 && <li class="err">{missingCost(t.noCost)} och ingår inte i summan.</li>}
        {wait > 0 && <li class="err">{pl(wait, 'skannad kod är', 'skannade koder är')} inte kopplade till någon artikel och räknas inte. De finns under Skanna.</li>}
        <li>Summa {fmtMoney(t.sum)} kr</li>
      </ul></>, 'Lås')
    if (ok) { s.lock(); toast('Inventeringen är låst. Spara gärna en säkerhetskopia under Filer.') }
  }
  return (
    <Sheet title="Inventeringar" onClose={onClose} foot={<>
      {s.locked
        ? <button type="button" class="btn" onClick={() => once(unlock)}>Lås upp</button>
        : <button type="button" class="btn" onClick={() => once(lock)}><Icon n="lock" s={18} />Lås den här</button>}
      <button type="button" class="btn primary" onClick={() => once(async () => { await s.newInventory({}); onClose(); toast('Ny inventering skapad. Priser och EAN följer med, antalen börjar om.') })}>Ny inventering</button></>}>
      <ul class="invs">
        {s.invs.map((i) => (
          <li key={i.id} class={i.id === s.active ? 'on' : ''}>
            <button type="button" onClick={async () => { await s.setActive(i.id); onClose() }}>
              <b>Bokslut {i.closing || 'utan datum'}</b>
              <span>{[i.bilaga && `Bilaga ${i.bilaga}`, i.lockedAt ? 'Låst' : 'Öppen', `skapad ${when(i.created)}`].filter(Boolean).join(' · ')}</span>
            </button>
            {s.invs.length > 1 && <button type="button" class="ibtn" aria-label={`Ta bort bokslut ${i.closing}`} onClick={async () => {
              if (await confirmBox('Ta bort inventeringen?', <p>Alla antal i bokslut {i.closing || 'utan datum'} raderas från plattan. Det går inte att ångra.</p>, 'Ta bort', true)) { setWaiting(i.id, []); await s.deleteInventory(i.id) }
            }}><Icon n="close" s={18} /></button>}
          </li>
        ))}
      </ul>
    </Sheet>
  )
}
