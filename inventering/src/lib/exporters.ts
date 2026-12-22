import { COMPANY, ORGNO } from './company.ts'
import { fmtInt, fmtMoney, missingCost } from './num.ts'
import { byGroup, isCounted, lineQty, lineTotal, totals, type Totals } from './store.ts'
import type { Inventory, SnapLine } from './types.ts'

export interface Doc { inv: Inventory; excluded: string[]; lines: SnapLine[]; onlyStock: boolean }
export const docName = (inv: Inventory, ext: string) => `Inventeringslista X-Vapes AB ${inv.closing || 'utan datum'}.${ext}`
const HEAD = ['Produktnamn', 'Art.nr', 'Antal i lager', 'Antal i butiken', 'EAN paket', 'EAN st', 'Inköpspris', 'Totalt']
const exText = (d: Doc) => (d.excluded.length ? `(Ingår ej: ${d.excluded.join(', ')})` : '')
export const pickLines = (l: SnapLine[], onlyStock: boolean) => (onlyStock ? l.filter((x) => lineQty(x) > 0) : l)
const perGroup = (lines: SnapLine[]) => {
  const m = new Map<string, SnapLine[]>()
  for (const l of lines) m.set(l.group, [...(m.get(l.group) ?? []), l])
  return [...m].sort((a, b) => byGroup(a[0], b[0])).map(([g, l]) => [g, totals(l)] as [string, Totals])
}

export async function makePdf(d: Doc): Promise<Blob> {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const font = async (f: string) => {
    const b = new Uint8Array(await (await fetch(new URL(`fonts/${f}`, document.baseURI))).arrayBuffer())
    let s = ''
    for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192))
    return btoa(s)
  }
  const [reg, semi] = await Promise.all([font('plex-400.ttf'), font('plex-600.ttf')])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true })
  doc.addFileToVFS('r.ttf', reg); doc.addFont('r.ttf', 'Plex', 'normal')
  doc.addFileToVFS('b.ttf', semi); doc.addFont('b.ttf', 'Plex', 'bold')
  doc.setProperties({ title: `Inventeringslista ${COMPANY} ${d.inv.closing}`, author: COMPANY })
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 12
  const text = (s: string, x: number, y: number, size: number, bold = false, align: 'left' | 'right' = 'left', grey = 20) =>
    doc.setFont('Plex', bold ? 'bold' : 'normal').setFontSize(size).setTextColor(grey).text(s, x, y, { align })

  /** Shrinks a text until it fits, and only then cuts it, with a visible mark. */
  const fit = (raw: string, x: number, y: number, size: number, max: number, bold = false) => {
    // The font has no emoji. Leave them out rather than printing empty boxes.
    let s = raw.replace(/\p{Extended_Pictographic}|\u200d|\ufe0f/gu, '').trim()
    doc.setFont('Plex', bold ? 'bold' : 'normal').setFontSize(size)
    while (size > 6.5 && doc.getTextWidth(s) > max) doc.setFontSize((size -= 0.5))
    if (doc.getTextWidth(s) > max) { while (s && doc.getTextWidth(`${s} …`) > max) s = s.slice(0, -1); s = `${s.trim()} …` }
    text(s, x, y, size, bold)
  }
  text('Inventeringslista', M, 18, 18, true)
  const ex: string[] = doc.setFont('Plex', 'normal').setFontSize(9.5).splitTextToSize(exText(d), W - 2 * M - 42)
  ex.forEach((l, i) => text(l, M, 24 + i * 4.4, 9.5, false, 'left', 90))
  const top = 29 + Math.max(0, ex.length - 1) * 4.4
  text(COMPANY, W - M, 17, 12, true, 'right')
  text(ORGNO, W - M, 22.5, 9.5, false, 'right', 90)
  const meta: [string, string][] = [['Bokslutsdatum', d.inv.closing], ['Bilaga nummer', d.inv.bilaga], ['Upprättat av', d.inv.madeBy], ['Bestyrks av', d.inv.attestedBy], ['Upprättat datum', d.inv.madeDate]]
  const mw = (W - 2 * M) / 5
  doc.setDrawColor(190).setLineWidth(0.2)
  meta.forEach(([k, v], i) => {
    doc.rect(M + i * mw, top, mw, 12)
    text(k, M + i * mw + 2, top + 4, 7, false, 'left', 100)
    fit(v, M + i * mw + 2, top + 9.3, 10, mw - 4, true)
  })

  const num = { halign: 'right' as const }
  const q = (v: number | null) => (v == null ? '' : fmtInt(v))
  const all = totals(d.lines)
  autoTable(doc, {
    startY: top + 17, margin: { left: M, right: M, top: 14, bottom: 14 }, theme: 'plain', head: [HEAD], rowPageBreak: 'avoid', showFoot: 'lastPage',
    body: d.lines.map((l) => [l.name, l.sku, q(l.lager), q(l.butik), l.eanPack, l.eanUnit, l.cost == null ? '' : fmtMoney(l.cost), !isCounted(l) ? '' : lineTotal(l) == null ? (lineQty(l) ? 'Pris saknas' : '') : fmtMoney(lineTotal(l)!)]),
    foot: [['Summa', '', fmtInt(all.lager), fmtInt(all.butik), '', '', '', fmtMoney(all.sum)]],
    styles: { font: 'Plex', fontSize: 7.6, cellPadding: { top: 1.15, bottom: 1.15, left: 1.4, right: 1.4 }, textColor: 20, lineColor: 215, lineWidth: { bottom: 0.1 } },
    headStyles: { fontStyle: 'bold', fillColor: 20, textColor: 255, fontSize: 7.6 },
    footStyles: { fontStyle: 'bold', fontSize: 9, lineColor: 20, lineWidth: { top: 0.5 } },
    columnStyles: { 0: { cellWidth: 'auto' }, 1: { cellWidth: 16 }, 2: { cellWidth: 21, ...num }, 3: { cellWidth: 23, ...num }, 4: { cellWidth: 28 }, 5: { cellWidth: 28 }, 6: { cellWidth: 21, ...num }, 7: { cellWidth: 26, ...num } },
    didParseCell: (c) => { if (c.section !== 'body' && [2, 3, 6, 7].includes(c.column.index)) c.cell.styles.halign = 'right' },
  })

  let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10
  const groups = perGroup(d.lines)
  if (y + 14 + groups.length * 5.4 + 46 > H - 14) { doc.addPage(); y = 20 }
  text('Sammanställning per varugrupp', M, y, 11, true)
  autoTable(doc, {
    startY: y + 3, margin: { left: M, right: W / 2 - 20, bottom: 14 }, theme: 'plain', head: [['Varugrupp', 'Artiklar', 'I lager', 'I butiken', 'Summa']],
    body: groups.map(([g, t]) => [g, fmtInt(t.n), fmtInt(t.lager), fmtInt(t.butik), fmtMoney(t.sum)]),
    foot: [['Totalt', fmtInt(all.n), fmtInt(all.lager), fmtInt(all.butik), `${fmtMoney(all.sum)} kr`]],
    styles: { font: 'Plex', fontSize: 8.5, cellPadding: 1.3, textColor: 20, lineColor: 215, lineWidth: { bottom: 0.1 } }, headStyles: { fontStyle: 'bold' }, footStyles: { fontStyle: 'bold', lineColor: 20, lineWidth: { top: 0.4 } },
    columnStyles: { 1: num, 2: num, 3: num, 4: num }, didParseCell: (c) => { if (c.section !== 'body' && c.column.index > 0) c.cell.styles.halign = 'right' },
  })
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6
  if (all.noCost) { text(`Obs: ${missingCost(all.noCost)} och ingår inte i summan.`, M, y, 9, true); y += 5 }
  text(`Inköpspriser exklusive moms. ${d.onlyStock ? 'Listan visar bara artiklar med antal.' : `${fmtInt(all.counted)} av ${fmtInt(all.n)} artiklar är räknade.`}${d.inv.lockedAt ? '' : ' Inventeringen är inte låst.'}`, M, y, 8, false, 'left', 90)
  if (y + 30 > H - 14) { doc.addPage(); y = 14 }
  y += 22
  const sw = (W - 2 * M - 16) / 2
  ;[['Upprättat av', d.inv.madeBy], ['Bestyrks av', d.inv.attestedBy]].forEach(([k, v], i) => {
    const x = M + i * (sw + 16)
    doc.setDrawColor(20).setLineWidth(0.3).line(x, y, x + sw, y)
    fit(`${k}${v ? `: ${v}` : ''}`, x, y + 5, 9, sw - 26)
    text('Ort och datum', x + sw, y + 5, 8, false, 'right', 90)
  })
  const pages = doc.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    text(`${COMPANY} ${ORGNO}  ·  Bokslut ${d.inv.closing || '–'}${d.inv.bilaga ? `  ·  Bilaga ${d.inv.bilaga}` : ''}`, M, H - 7, 7.5, false, 'left', 100)
    text(`Sida ${p} av ${pages}`, W - M, H - 7, 7.5, false, 'right', 100)
  }
  return doc.output('blob')
}

export async function makeXlsx(d: Doc): Promise<Blob> {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  wb.creator = COMPANY
  const ws = wb.addWorksheet('Inventeringslista', {
    views: [{ state: 'frozen', ySplit: 8, xSplit: 1 }],
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '8:8' },
    headerFooter: { oddFooter: `&L${COMPANY} ${ORGNO}&RSida &P av &N` },
  })
  ws.columns = [62, 11, 14, 15, 18, 18, 14, 17, 18].map((width) => ({ width }))
  ws.getCell('A1').value = 'Inventeringslista'; ws.getCell('A1').font = { bold: true, size: 18 }
  ws.getCell('A2').value = exText(d); ws.getCell('A2').font = { color: { argb: 'FF666666' } }
  ws.getCell('A3').value = `${COMPANY}  ${ORGNO}`; ws.getCell('A3').font = { bold: true }
  ;([['B', 'Bokslutsdatum', d.inv.closing], ['C', 'Bilaga nummer', d.inv.bilaga], ['E', 'Upprättat av', d.inv.madeBy], ['F', 'Bestyrks av', d.inv.attestedBy], ['H', 'Upprättat datum', d.inv.madeDate]] as const).forEach(([c, k, v]) => {
    ws.getCell(`${c}5`).value = k; ws.getCell(`${c}5`).font = { size: 9, color: { argb: 'FF666666' } }
    ws.getCell(`${c}6`).value = v; ws.getCell(`${c}6`).font = { bold: true }
  })
  const first = 9, last = Math.max(first, first + d.lines.length - 1)
  const all = totals(d.lines)
  ws.getCell('A5').value = 'Summa varulager'; ws.getCell('A5').font = { size: 9, color: { argb: 'FF666666' } }
  ws.getCell('A6').value = { formula: `SUM(H${first}:H${last})`, result: all.sum / 100 }
  ws.getCell('A6').font = { bold: true, size: 13 }; ws.getCell('A6').numFmt = '#,##0.00" kr"'; ws.getCell('A6').alignment = { horizontal: 'left' }
  if (all.noCost) { ws.getCell('A7').value = `Obs: ${missingCost(all.noCost)} och ingår inte i summan.`; ws.getCell('A7').font = { bold: true, color: { argb: 'FFC8201A' } } }
  const head = ws.getRow(8)
  head.values = [...HEAD, 'Varugrupp']
  head.height = 20
  head.eachCell((c, i) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF141414' } }
    c.alignment = { vertical: 'middle', horizontal: [3, 4, 7, 8].includes(i) ? 'right' : 'left', indent: i === 5 || i === 9 ? 1 : 0 }
  })
  d.lines.forEach((l, i) => {
    const n = first + i
    const r = ws.getRow(n)
    r.values = [l.name, l.sku, l.lager, l.butik, l.eanPack || null, l.eanUnit || null, l.cost == null ? null : l.cost / 100, { formula: `IF(AND(G${n}="",C${n}+D${n}>0),"Pris saknas",(C${n}+D${n})*G${n})`, result: isCounted(l) && lineQty(l) > 0 && l.cost == null ? 'Pris saknas' : (lineTotal(l) ?? 0) / 100 }, l.group]
    r.getCell(5).numFmt = '@'; r.getCell(6).numFmt = '@'
    r.getCell(5).alignment = r.getCell(9).alignment = { horizontal: 'left', indent: 1 }
    r.getCell(7).numFmt = '#,##0.00'; r.getCell(8).numFmt = '#,##0.00;-#,##0.00;""'; r.getCell(8).alignment = { horizontal: 'right' }
  })
  const s = ws.getRow(last + 1)
  s.values = ['Summa', null, { formula: `SUM(C${first}:C${last})`, result: all.lager }, { formula: `SUM(D${first}:D${last})`, result: all.butik }, null, null, null, { formula: `SUM(H${first}:H${last})`, result: all.sum / 100 }]
  s.font = { bold: true }; s.getCell(8).numFmt = '#,##0.00'
  s.eachCell({ includeEmpty: true }, (c, i) => { if (i < 9) c.border = { top: { style: 'medium' } } })
  ws.autoFilter = { from: { row: 8, column: 1 }, to: { row: last, column: 9 } }

  const g = wb.addWorksheet('Per varugrupp')
  g.columns = [28, 12, 14, 15, 18].map((width) => ({ width }))
  g.getRow(1).values = ['Varugrupp', 'Artiklar', 'Antal i lager', 'Antal i butiken', 'Summa']; g.getRow(1).font = { bold: true }
  const groups = perGroup(d.lines), R = (c: string) => `Inventeringslista!$${c}$${first}:$${c}$${last}`
  groups.forEach(([name, t], i) => {
    const n = i + 2
    g.getRow(n).values = [name, { formula: `COUNTIF(${R('I')},A${n})`, result: t.n }, { formula: `SUMIF(${R('I')},A${n},${R('C')})`, result: t.lager }, { formula: `SUMIF(${R('I')},A${n},${R('D')})`, result: t.butik }, { formula: `SUMIF(${R('I')},A${n},${R('H')})`, result: t.sum / 100 }]
  })
  const n = groups.length + 2
  if (groups.length) {
    g.getRow(n).values = ['Totalt', ...(['B', 'C', 'D', 'E'] as const).map((c, i) => ({ formula: `SUM(${c}2:${c}${n - 1})`, result: [all.n, all.lager, all.butik, all.sum / 100][i] }))]
    g.getRow(n).font = { bold: true }
  }
  g.getColumn(5).numFmt = '#,##0.00'
  return new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}
