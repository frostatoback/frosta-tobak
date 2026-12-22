import { useEffect, useRef, useState } from 'preact/hooks'
import { cleanEan, codeOk, editMoney, eanOk, fmtInt, fmtMoney, looksLikeEan, parseMoney, parseQty } from '../lib/num.ts'
import { store } from '../lib/store.ts'
import { toast } from './kit.tsx'

export type Col = 'lager' | 'butik' | 'eanPack' | 'eanUnit' | 'cost' | 'packSize'
export const COL_LABEL: Record<Col, string> = { lager: 'Antal i lager', butik: 'Antal i butiken', eanPack: 'EAN paket', eanUnit: 'EAN st', cost: 'Inköpspris', packSize: 'Antal styck i ett paket' }
const PARSE: Partial<Record<Col, (s: string) => number | null | undefined>> = {
  cost: parseMoney,
  packSize: (s) => { const v = parseQty(s); return v === 0 || (v ?? 0) > 9999 ? undefined : v },
}

interface Props {
  id: number
  name: string
  col: Col
  value: number | string | null
  disabled?: boolean
  index?: number
  onMove?: (dir: 1 | -1) => void
  onScan?: (code: string) => void
  /** Called once when the field is left with another value than it had. */
  onEdited?: () => void
  inputId?: string
}

// The field being edited. When the app is hidden or closed no blur event comes, so it is saved from here.
let flush: (() => void) | null = null
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush?.() })
  window.addEventListener('pagehide', () => flush?.())
}

/**
 * One editable value, saved on every keystroke. Whatever is not a valid value gives back the one that was there
 * before, never a part of what was typed: a barcode scanned into a quantity must not become stock.
 */
export function Cell({ id, name, col, value, disabled, index, onMove, onScan, onEdited, inputId }: Props) {
  const ean = col === 'eanPack' || col === 'eanUnit'
  const [text, setText] = useState<string | null>(null)
  const draft = useRef<string | null>(null)
  const start = useRef<number | string | null>(null)
  const typed = useRef(0)
  const edit = value == null ? '' : col === 'cost' ? editMoney(value as number) : String(value)
  const shown = value == null ? '' : col === 'cost' ? fmtMoney(value as number) : ean ? String(value) : fmtInt(value as number)
  const parse = PARSE[col] ?? parseQty
  const bad = text != null && (ean ? !!text && !codeOk(text) && text.length > 13 : parse(text) === undefined)

  const save = (v: number | string | null) => {
    if (ean) store.setEan(id, col, String(v ?? ''))
    else if (col === 'cost' || col === 'packSize') store.patchArticle(id, { [col]: v as number | null })
    else store.setCount(id, col as 'lager' | 'butik', v as number | null)
  }
  const change = (s: string) => {
    setText(s)
    draft.current = s
    if (ean) return save(eanOk(s) ? s : start.current)
    const v = parse(s)
    save(v === undefined ? start.current : v)
  }
  const commitEan = (s: string) => {
    const code = cleanEan(s)
    if (code && !codeOk(code)) {
      save(start.current)
      return toast(`"${s}" kan inte vara en EAN-kod. Fältet är oförändrat.`, { bad: true })
    }
    const clash = store.setEan(id, col as 'eanPack' | 'eanUnit', code)
    if (clash) {
      save(start.current)
      toast(clash.id === id ? `${code} är redan artikelns andra EAN. Koden sparades inte.` : `${code} används redan av ${clash.sku} ${clash.name}. Koden sparades inte.`, { bad: true })
    } else if (code && !eanOk(code)) toast(`${code} har fel kontrollsiffra. Den är sparad, men kontrollera den gärna.`, { bad: true })
  }
  const leave = () => {
    const s = draft.current
    draft.current = null
    flush = null
    if (s != null) {
      if (ean) { if (cleanEan(s) !== start.current) commitEan(s) }
      else if (parse(s) === undefined) {
        save(start.current)
        toast(looksLikeEan(s) ? `${s} är en streckkod. ${COL_LABEL[col]} är oförändrat.` : `"${s}" är inte ${col === 'cost' ? 'ett tydligt pris. Skriv till exempel 1234 eller 32,50' : 'ett giltigt antal'}. Det gamla värdet står kvar.`, { bad: true })
      }
    }
    setText(null)
    if (s != null && !ean && parse(s) !== undefined && parse(s) !== start.current) onEdited?.()
  }
  const leaveRef = useRef(leave)
  leaveRef.current = leave
  // The list only draws visible rows. If one is scrolled away mid-edit, no blur event comes.
  useEffect(() => () => { if (draft.current != null) leaveRef.current() }, [])

  const undo = () => { save(start.current); draft.current = null }
  return (
    <input
      id={inputId} class={`cell ${col}${bad ? ' bad' : ''}`} data-r={index} data-c={col} type="text" autocomplete="off" spellcheck={false}
      inputMode={col === 'cost' ? 'decimal' : 'numeric'} enterKeyHint={onMove ? 'next' : 'done'} maxLength={40}
      aria-label={`${COL_LABEL[col]}, ${name}`} aria-invalid={bad || undefined} disabled={disabled} placeholder={col === 'lager' || col === 'butik' ? '' : '–'}
      value={text ?? shown}
      onFocus={(e) => {
        start.current = ean ? (value ?? '') : value
        typed.current = 0
        flush = () => leaveRef.current()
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
        if (/^\d$/.test(e.key)) typed.current++
        // A slow scanner is not recognised by its pace, but a 13-digit "quantity" that came key by key is a scan. A pasted one is not.
        if ((e.key === 'Enter' || e.key === 'Tab') && !ean && draft.current != null && typed.current >= 8 && looksLikeEan(s) && onScan) {
          e.preventDefault()
          undo()
          setText(null)
          e.currentTarget.blur()
          return onScan(s)
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          if (onMove) onMove(1)
          else e.currentTarget.blur()
        } else if (e.key === 'ArrowDown' && onMove) { e.preventDefault(); onMove(1) }
        else if (e.key === 'ArrowUp' && onMove) { e.preventDefault(); onMove(-1) }
        else if (e.key === 'Escape') {
          e.stopPropagation()
          e.preventDefault()
          undo()
          e.currentTarget.blur()
        }
      }}
    />
  )
}
