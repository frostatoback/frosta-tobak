import { useEffect, useRef, useState } from 'preact/hooks'
import { cleanEan, editMoney, eanOk, fmtInt, fmtMoney, looksLikeEan, parseMoney, parseQty } from '../lib/num.ts'
import { store } from '../lib/store.ts'
import { toast } from './kit.tsx'

export type Col = 'lager' | 'butik' | 'eanPack' | 'eanUnit' | 'cost'
export const COL_LABEL: Record<Col, string> = { lager: 'Antal i lager', butik: 'Antal i butiken', eanPack: 'EAN paket', eanUnit: 'EAN st', cost: 'Inköpspris' }

interface Props {
  id: number
  name: string
  col: Col
  value: number | string | null
  disabled?: boolean
  index?: number
  onMove?: (dir: 1 | -1) => void
  onScan?: (code: string) => void
  inputId?: string
}

/** One editable value. Numbers are saved on every keystroke; an EAN is saved when the field is left. */
export function Cell({ id, name, col, value, disabled, index, onMove, onScan, inputId }: Props) {
  const ean = col === 'eanPack' || col === 'eanUnit'
  const [text, setText] = useState<string | null>(null)
  const draft = useRef<string | null>(null)
  const edit = value == null ? '' : col === 'cost' ? editMoney(value as number) : String(value)
  const shown = value == null ? '' : col === 'cost' ? fmtMoney(value as number) : ean ? String(value) : fmtInt(value as number)
  const parse = (s: string) => (col === 'cost' ? parseMoney(s) : parseQty(s))
  const bad = text != null && !ean && parse(text) === undefined

  const save = (v: number | null) => (col === 'cost' ? store.patchArticle(id, { cost: v }) : store.setCount(id, col as 'lager' | 'butik', v))
  const change = (s: string) => {
    setText(s)
    draft.current = s
    if (ean) return
    const v = parse(s)
    if (v !== undefined) save(v)
  }
  const commitEan = (s: string) => {
    const code = cleanEan(s)
    if (code === value) return
    const clash = store.setEan(id, col as 'eanPack' | 'eanUnit', code)
    if (clash) toast(`${code} används redan av ${clash.sku} ${clash.name}. Koden sparades inte.`, { bad: true })
    else if (code && !eanOk(code)) toast(`${code} har fel kontrollsiffra. Den är sparad, men kontrollera den gärna.`, { bad: true })
  }
  const leave = () => {
    const s = draft.current
    draft.current = null
    if (s != null) {
      if (ean) commitEan(s)
      else if (parse(s) === undefined) toast(`"${s}" är inte ${col === 'cost' ? 'ett giltigt pris' : 'ett giltigt antal'}. Senaste giltiga värdet står kvar.`, { bad: true })
    }
    setText(null)
  }
  // The list only draws visible rows. If one is scrolled away mid-edit, no blur event comes.
  const leaveRef = useRef(leave)
  leaveRef.current = leave
  useEffect(() => () => { if (draft.current != null && ean) leaveRef.current() }, [])

  const start = useRef<number | null>(null)
  return (
    <input
      id={inputId} class={`cell ${col}${bad ? ' bad' : ''}`} data-r={index} data-c={col} type="text" autocomplete="off" spellcheck={false}
      inputMode={col === 'cost' ? 'decimal' : 'numeric'} enterKeyHint={onMove ? 'next' : 'done'} maxLength={ean ? 20 : 14}
      aria-label={`${COL_LABEL[col]}, ${name}`} aria-invalid={bad || undefined} disabled={disabled} placeholder={ean || col === 'cost' ? '–' : ''}
      value={text ?? shown}
      onFocus={(e) => {
        start.current = typeof value === 'number' ? value : null
        const el = e.currentTarget
        // Select at once, so typing (or a handheld scanner) that starts immediately replaces the old value.
        el.value = edit
        el.select()
        setText(edit)
        // The tap that gave focus clears the selection again. Restore it, unless something was typed meanwhile.
        setTimeout(() => { if (document.activeElement === el && draft.current == null) el.select() }, 0)
      }}
      onInput={(e) => change(e.currentTarget.value)}
      onBlur={leave}
      onKeyDown={(e) => {
        const s = e.currentTarget.value
        if (e.key === 'Enter') {
          e.preventDefault()
          // A handheld scanner types into whatever has focus. A 13-digit "quantity" is a scan, not stock.
          if (!ean && looksLikeEan(s) && onScan) {
            draft.current = null
            save(start.current)
            setText(null)
            e.currentTarget.blur()
            return onScan(s)
          }
          if (onMove) onMove(1)
          else e.currentTarget.blur()
        } else if (e.key === 'ArrowDown' && onMove) { e.preventDefault(); onMove(1) }
        else if (e.key === 'ArrowUp' && onMove) { e.preventDefault(); onMove(-1) }
        else if (e.key === 'Escape') {
          e.stopPropagation()
          e.preventDefault()
          if (!ean) save(start.current)
          draft.current = null
          e.currentTarget.blur()
        }
      }}
    />
  )
}
