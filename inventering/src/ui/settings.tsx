import { useEffect, useState } from 'preact/hooks'
import { COMPANY, ORGNO } from '../lib/company.ts'
import { native } from '../lib/shop.ts'
import { useStore } from '../lib/store.ts'
import { toast } from './kit.tsx'
import { syncState, tryKey } from './sync.ts'

type InstallEvent = Event & { prompt(): Promise<void> }
let install: InstallEvent | null = null
const waiting = new Set<() => void>()
if (typeof window !== 'undefined') window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); install = e as InstallEvent; waiting.forEach((f) => f()) })

export function SettingsView() {
  const s = useStore()
  const st = syncState()
  const [key, setKey] = useState(s.settings.wcKey)
  const [secret, setSecret] = useState(s.settings.wcSecret)
  const [err, setErr] = useState('')
  const [, tick] = useState(0)
  useEffect(() => { const f = () => tick((n) => n + 1); waiting.add(f); return () => { waiting.delete(f) } }, [])
  const save = async (e: Event) => {
    e.preventDefault()
    setErr('')
    if (!/^ck_\w+$/.test(key.trim()) || !/^cs_\w+$/.test(secret.trim())) return setErr('Nyckeln ska börja med ck_ och hemligheten med cs_.')
    try {
      const msg = await tryKey(key, secret)
      s.patchSettings({ wcKey: key.trim(), wcSecret: secret.trim() })
      toast(`Nyckeln fungerar och är sparad.${msg}`)
    } catch (x) { setErr(x instanceof Error ? x.message : String(x)) }
  }
  const standalone = native() || matchMedia('(display-mode: standalone)').matches
  const apple = /iPad|iPhone|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1
  return (
    <div class="page">
      <div class="cols">
        <section class="panel">
          <h2>Inköpspris, EAN och saldo från WooCommerce</h2>
          <p>Frivilligt. Finns uppgifterna i butiken fyller appen i dem åt dig. Det du själv har skrivit ersätts aldrig.</p>
          <ol class="steps"><li>Öppna WordPress för vapespecialisten.se.</li><li>Gå till WooCommerce, Inställningar, Avancerat, REST API.</li><li>Lägg till en nyckel med behörigheten <b>Läs</b>.</li></ol>
          <form onSubmit={save}>
            <label class="field"><span>Konsumentnyckel</span><input type="text" value={key} placeholder="ck_" autocomplete="off" spellcheck={false} onInput={(e) => setKey(e.currentTarget.value)} /></label>
            <label class="field"><span>Konsumenthemlighet</span><input type="password" value={secret} placeholder="cs_" autocomplete="off" onInput={(e) => setSecret(e.currentTarget.value)} /></label>
            {err && <p class="err">{err}</p>}
            {st.busy && <><p class="hint">{st.text}</p><progress max={st.total} value={st.done} aria-label="Hämtar" /></>}
            <div class="row-btns"><button class="btn primary" disabled={st.busy || !key || !secret}>Testa och spara</button>
              {s.settings.wcKey && <button type="button" class="btn quiet" onClick={() => { s.patchSettings({ wcKey: '', wcSecret: '' }); setKey(''); setSecret(''); toast('Nyckeln är borttagen från plattan.') }}>Ta bort nyckeln</button>}</div>
          </form>
          <p class="hint">Nyckeln sparas bara på den här plattan och följer aldrig med i säkerhetskopior.</p>
        </section>
        <section class="panel">
          <h2>Appen</h2>
          <label class="switch"><input type="checkbox" checked={s.settings.sound} onChange={(e) => s.patchSettings({ sound: e.currentTarget.checked })} />Ljud vid skanning</label>
          {!standalone && (install
            ? <div class="row-btns"><button type="button" class="btn" onClick={() => { void install?.prompt(); install = null; tick((n) => n + 1) }}>Installera appen på plattan</button></div>
            : <p class="note">{apple ? 'Installera på iPad: öppna sidan i Safari, tryck på Dela och välj Lägg till på hemskärmen.' : 'Installera: öppna webbläsarens meny och välj Installera app eller Lägg till på startskärmen.'}</p>)}
          <p class="hint">{COMPANY} {ORGNO}<br />Version {__APP_VERSION__}</p>
        </section>
      </div>
    </div>
  )
}
