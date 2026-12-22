import { useState } from 'preact/hooks'
import { fmtInt, fmtMoney, eanKey } from '../lib/num.ts'
import { isCounted, lineQty, lineTotal, OWN_GROUP, useStore } from '../lib/store.ts'
import { Cell } from './cell.tsx'
import { confirmBox, Icon, Sheet, Thumb, toast, useOnce } from './kit.tsx'
import { ScanSheet } from './scan.tsx'

export function Detail({ id, onClose, onScan }: { id: number; onClose: () => void; onScan: (code: string) => void }) {
  const s = useStore()
  const once = useOnce()
  const [scan, setScan] = useState<'' | 'eanUnit' | 'eanPack'>('')
  const l = s.line(id)
  if (!l) return null
  const r = l.row, a = s.article(id), why = r && !s.inv.snap ? s.reason(r) : ''
  const own = id < 0
  const step = (f: 'lager' | 'butik', label: string) => (
    <div class="stepper">
      <label for={`d-${f}`}>{label}</label>
      <div>
        <button type="button" disabled={s.locked || !l[f]} onClick={() => s.addCount(id, f, -1)} aria-label={`Minska ${label.toLowerCase()}`}><Icon n="minus" /></button>
        <Cell inputId={`d-${f}`} id={id} name={l.name} col={f} value={l[f]} disabled={s.locked} onScan={onScan} />
        <button type="button" disabled={s.locked} onClick={() => s.addCount(id, f, 1)} aria-label={`Öka ${label.toLowerCase()}`}><Icon n="plus" /></button>
      </div>
    </div>
  )
  const picked = async (f: 'eanUnit' | 'eanPack', code: string) => {
    const old = s.article(id)[f]
    setScan('')
    if (old && eanKey(old) === eanKey(code)) return toast(`${code} är redan sparad.`)
    if (old && !(await confirmBox('Byta EAN?', <p>Artikeln har redan {old} som EAN för {f === 'eanUnit' ? 'styck' : 'paket'}. Den ersätts med {code}.</p>, 'Byt'))) return
    const c = s.setEan(id, f, code)
    if (c) toast(c.id === id ? `${code} är redan artikelns andra EAN.` : `${code} används redan av ${c.sku} ${c.name}.`, { bad: true })
  }
  const ean = (f: 'eanUnit' | 'eanPack', label: string) => (
    <div class="field"><label for={`d-${f}`}>{label}</label>
      <div class="with-btn"><Cell inputId={`d-${f}`} id={id} name={l.name} col={f} value={l[f]} disabled={s.locked} />
        <button type="button" class="btn" disabled={s.locked} onClick={() => setScan(f)} aria-label={`Skanna ${label}`}><Icon n="scan" /></button></div></div>
  )
  const tot = lineTotal(l)
  const worth = `${fmtInt(lineQty(l))} st${tot ? ` värda ${fmtMoney(tot)} kr` : ''}`
  const removeOwn = () => once(async () => {
    const other = await s.countedElsewhere(id)
    const ok = await confirmBox('Ta bort artikeln?', <>
      <p>{l.name} tas bort ur den här inventeringen{lineQty(l) > 0 && `, med ${worth}`}.</p>
      {other.length > 0 && <p class="note">Den är också räknad i bokslut {other.map((i) => i.closing || 'utan datum').join(' och ')}. Där står den kvar med antal och pris.</p>}
    </>, 'Ta bort', true)
    if (ok) { onClose(); await s.deleteOwn(id) }
  })
  const leaveOut = () => once(async () => {
    if (isCounted(l) && !(await confirmBox('Ta bort ur listan?', <p>Artikeln är räknad. {worth} försvinner ur summan. Antalet sparas och kommer tillbaka om du tar med artikeln igen.</p>, 'Ta bort ur listan', true))) return
    const before = a.include
    s.patchArticle(id, { include: 'out' })
    onClose()
    toast('Artikeln är borttagen ur listan. Du hittar den under Butiken.', { action: { label: 'Ångra', run: () => s.patchArticle(id, { include: before }) } })
  })
  return (
    <Sheet title={l.name} onClose={onClose} wide kind="detail" foot={<>
      {!s.locked && (own && !r?.gone
        ? <button type="button" class="btn quiet" onClick={removeOwn}>Ta bort artikeln</button>
        : why
          ? <button type="button" class="btn" onClick={() => { s.include(id); toast('Artikeln är med i listan.') }}>Ta med i listan</button>
          : <button type="button" class="btn quiet" onClick={leaveOut}>Ta bort ur listan</button>)}
      <button type="button" class="btn primary" onClick={onClose}>Klar</button></>}>
      <div class="detail">
        <div class="d-side">
          <Thumb src={(r?.img ?? '').replace('-150x150', '-300x300')} name={l.name} size={150} />
          <dl class="facts">
            <div><dt>Art.nr</dt><dd>{l.sku || '–'}</dd></div>
            <div><dt>Varugrupp</dt><dd>{l.group}{l.sub && <><br /><small>{l.sub}</small></>}</dd></div>
            {r && !own && l.group !== OWN_GROUP && <>
              <div><dt>Pris i butiken</dt><dd>{r.price ? `${fmtMoney(r.price)} kr` : '–'}<br /><small>inkl. moms</small></dd></div>
              <div><dt>Status</dt><dd>{r.gone ? 'Borttagen' : r.inStock ? 'I lager på sajten' : 'Slut på sajten'}</dd></div>
              {r.shopQty != null && <div><dt>Saldo på sajten</dt><dd>{fmtInt(r.shopQty)} st{l.lager != null || l.butik != null ? <><br /><small>Skillnad {lineQty(l) - r.shopQty > 0 ? '+' : ''}{fmtInt(lineQty(l) - r.shopQty)}</small></> : null}</dd></div>}
            </>}
          </dl>
        </div>
        <div class="d-main">
          {why && <p class="note">Ingår inte i listan: ({why})</p>}
          <div class="steppers">{step('lager', 'Antal i lager')}{step('butik', 'Antal i butiken')}</div>
          <div class="d-grid">
            {ean('eanUnit', 'EAN för styck')}{ean('eanPack', 'EAN för paket')}
            <div class="field"><label for="d-cost">Inköpspris per styck, exkl. moms</label><Cell inputId="d-cost" id={id} name={l.name} col="cost" value={l.cost} disabled={s.locked} onScan={onScan} /></div>
            <div class="field"><label for="d-pack">Antal styck i ett paket</label>
              <Cell inputId="d-pack" id={id} name={l.name} col="packSize" value={a.packSize} disabled={s.locked} onScan={onScan} /></div>
          </div>
          <p class="d-total"><span>{fmtInt(lineQty(l))} st × {l.cost == null ? 'inköpspris saknas' : `${fmtMoney(l.cost)} kr`}</span><strong>{tot == null ? '–' : `${fmtMoney(tot)} kr`}</strong></p>
        </div>
      </div>
      {scan && <ScanSheet pick={(code) => void picked(scan, code)} title={scan === 'eanUnit' ? 'Skanna EAN för styck' : 'Skanna EAN för paket'} onClose={() => setScan('')} />}
    </Sheet>
  )
}
