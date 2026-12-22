import { useState } from 'preact/hooks'
import { fmtInt, fmtMoney, parseQty } from '../lib/num.ts'
import { lineQty, lineTotal, OWN_GROUP, useStore } from '../lib/store.ts'
import { Cell } from './cell.tsx'
import { confirmBox, Icon, Sheet, Thumb, toast } from './kit.tsx'
import { ScanSheet } from './scan.tsx'

export function Detail({ id, onClose }: { id: number; onClose: () => void }) {
  const s = useStore()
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
        <Cell inputId={`d-${f}`} id={id} name={l.name} col={f} value={l[f]} disabled={s.locked} />
        <button type="button" disabled={s.locked} onClick={() => s.addCount(id, f, 1)} aria-label={`Öka ${label.toLowerCase()}`}><Icon n="plus" /></button>
      </div>
    </div>
  )
  const ean = (f: 'eanUnit' | 'eanPack', label: string) => (
    <div class="field"><label for={`d-${f}`}>{label}</label>
      <div class="with-btn"><Cell inputId={`d-${f}`} id={id} name={l.name} col={f} value={l[f]} disabled={s.locked} />
        <button type="button" class="btn" disabled={s.locked} onClick={() => setScan(f)} aria-label={`Skanna ${label}`}><Icon n="scan" /></button></div></div>
  )
  const tot = lineTotal(l)
  return (
    <Sheet title={l.name} onClose={onClose} wide foot={<>
      {!s.locked && (own
        ? <button type="button" class="btn quiet" onClick={async () => { if (await confirmBox('Ta bort artikeln?', <p>{l.name} raderas med antal, pris och EAN.</p>, 'Ta bort', true)) { onClose(); s.deleteOwn(id) } }}>Ta bort artikeln</button>
        : why
          ? <button type="button" class="btn" onClick={() => { s.patchArticle(id, { include: 'in' }); toast('Artikeln är med i listan.') }}>Ta med i listan</button>
          : <button type="button" class="btn quiet" onClick={() => {
              const before = a.include
              s.patchArticle(id, { include: 'out' })
              onClose()
              toast('Artikeln är borttagen ur listan. Du hittar den under Butiken.', { action: { label: 'Ångra', run: () => s.patchArticle(id, { include: before }) } })
            }}>Ta bort ur listan</button>)}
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
            <div class="field"><label for="d-cost">Inköpspris per styck, exkl. moms</label><Cell inputId="d-cost" id={id} name={l.name} col="cost" value={l.cost} disabled={s.locked} /></div>
            <div class="field"><label for="d-pack">Antal styck i ett paket</label>
              <input id="d-pack" class="cell" type="text" inputMode="numeric" maxLength={4} disabled={s.locked} placeholder="–" value={a.packSize ?? ''}
                onInput={(e) => { const v = parseQty(e.currentTarget.value); if (v !== undefined) s.patchArticle(id, { packSize: v || null }) }} /></div>
          </div>
          <p class="d-total"><span>{fmtInt(lineQty(l))} st × {l.cost == null ? 'inköpspris saknas' : `${fmtMoney(l.cost)} kr`}</span><strong>{tot == null ? '–' : `${fmtMoney(tot)} kr`}</strong></p>
        </div>
      </div>
      {scan && <ScanSheet pick={(code) => { const c = s.setEan(id, scan, code); setScan(''); if (c) toast(`${code} används redan av ${c.sku} ${c.name}.`, { bad: true }) }} title={scan === 'eanUnit' ? 'Skanna EAN för styck' : 'Skanna EAN för paket'} onClose={() => setScan('')} />}
    </Sheet>
  )
}
