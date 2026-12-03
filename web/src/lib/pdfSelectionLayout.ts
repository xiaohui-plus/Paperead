// Both axes are measured in units of the page width, so distances are comparable.
export interface TextBox {
  left: number
  top: number
  right: number
  bottom: number
}

export interface TextRun extends TextBox {
  text: string
}

export interface TextLine<T extends TextRun> extends TextBox {
  runs: T[]
  cell?: { table: number; row: number; column: number }
}

export interface TextCaret {
  line: number
  run: number
  offset: number
}

function bounds<T extends TextRun>(runs: T[]): TextLine<T> {
  return {
    runs,
    left: runs[0].left,
    right: Math.max(...runs.map((run) => run.right)),
    top: Math.min(...runs.map((run) => run.top)),
    bottom: Math.max(...runs.map((run) => run.bottom)),
  }
}

const centerY = (box: TextBox) => (box.top + box.bottom) / 2
const height = (box: TextBox) => box.bottom - box.top

function visualRows<T extends TextRun>(runs: T[]): TextLine<T>[] {
  const sorted = [...runs].sort((a, b) => centerY(a) - centerY(b) || a.left - b.left)
  const rows: T[][] = []
  let anchor: T | undefined
  for (const run of sorted) {
    if (anchor && Math.abs(centerY(anchor) - centerY(run)) <= Math.max(height(run), height(anchor)) * 0.46) {
      rows[rows.length - 1].push(run)
      // An elevated affiliation number can arrive before the main text of its line.
      if (height(run) > height(anchor)) anchor = run
    } else {
      rows.push([run])
      anchor = run
    }
  }
  return rows.map((row) => bounds(row.sort((a, b) => a.left - b.left)))
}

/** Use visible text segments as column evidence. BabelDOC can emit each glyph as a separate run. */
function lineSegments<T extends TextRun>(row: TextLine<T>): TextLine<T>[] {
  const [first, ...rest] = row.runs
  const groups = [[first]]
  let right = first.right
  let previous = first
  for (const run of rest) {
    const gap = run.left - right
    const wordSpace = Math.max(0.005, Math.min(height(previous), height(run)) * 0.44)
    // A long run on each side can mark a narrow gutter, even when the left text slightly overflows.
    const longRuns = previous.right - previous.left > 0.13 && run.right - run.left > 0.13
    if (gap > wordSpace || (longRuns && gap >= -0.012)) {
      groups.push([run])
      right = run.right
    } else {
      groups[groups.length - 1].push(run)
      right = Math.max(right, run.right)
    }
    previous = run
  }
  return groups.map(bounds)
}

interface ReadingSection<T extends TextRun> extends TextBox {
  lines: TextLine<T>[]
  segments?: TextLine<T>[]
}

function readAtGutter<T extends TextRun>(sections: ReadingSection<T>[], anchor: number) {
  const gutter = anchor - 0.001
  const ordered: TextLine<T>[] = []
  const original: TextLine<T>[] = []
  const left: TextLine<T>[] = []
  const right: TextLine<T>[] = []
  let aligned = 0
  let score = 0

  // Confirm columns within each vertical band. A full-width abstract or heading can sit
  // above a real pair of columns, and must not inherit the split from farther down the page.
  const flush = () => {
    const leftText = left.filter((line) => line.right - line.left > 0.1 && !line.cell)
    const rightText = right.filter((line) => line.right - line.left > 0.1 && !line.cell)
    if (aligned >= 3 && leftText.length >= 3 && rightText.length >= 3 &&
      rightText[0].top <= leftText[leftText.length - 1].bottom &&
      leftText[0].top <= rightText[rightText.length - 1].bottom) {
      ordered.push(...left, ...right)
      score += aligned
    } else {
      ordered.push(...original)
    }
    original.length = 0
    left.length = 0
    right.length = 0
    aligned = 0
  }

  for (const section of sections) {
    const segments = section.segments
    const firstLine = section.lines[0]
    const folio = section.top < 0.07 && segments && firstLine.runs.length === 1 &&
      /^\d+$/.test(firstLine.runs[0].text.trim())
    const spansGutter = segments
      ? segments.some((segment) => segment.left < gutter - 0.06 && segment.right > gutter + 0.06)
      : section.left < gutter && section.right > gutter
    if (spansGutter || folio) {
      flush()
      ordered.push(...section.lines)
      continue
    }

    original.push(...section.lines)
    if (!segments) {
      const column = section.left < gutter ? left : right
      column.push(...section.lines)
      continue
    }
    const leftRuns = segments.filter((segment) => segment.left < gutter).flatMap(({ runs }) => runs)
    const rightRuns = segments.filter((segment) => segment.left >= gutter).flatMap(({ runs }) => runs)
    if (leftRuns.length) left.push(bounds(leftRuns))
    if (rightRuns.length) {
      const line = bounds(rightRuns)
      right.push(line)
      if (line.left - anchor < 0.006 && line.right - line.left > 0.1) aligned++
    }
  }
  flush()
  return { ordered, score }
}

function tableLines<T extends TextRun>(runs: T[], table: number): TextLine<T>[] {
  const rows = visualRows(runs)
  const starts = rows.flatMap((row) => row.runs.filter((run, index) =>
    index === 0 || run.left - row.runs[index - 1].right > height(run) * 0.65,
  ).map((run) => run.left)).sort((a, b) => a - b)
  const clusters: number[][] = []
  for (const x of starts) {
    const last = clusters[clusters.length - 1]
    if (last && x - last[0] < 0.015) last.push(x)
    else clusters.push([x])
  }
  const columns = clusters.filter((xs) => xs.length >= Math.max(2, rows.length * 0.12))
    .map((xs) => xs[0])
  if (columns.length < 2) return rows

  const result: TextLine<T>[] = []
  let rowNumber = -1
  let rowStart: TextLine<T> | undefined
  let startedColumns = 0
  for (const row of rows) {
    const cells = new Map<number, T[]>()
    let column = 0
    for (const run of row.runs) {
      // The anchor is the repeated left edge, with tolerance for mixed fonts and indentation.
      while (column + 1 < columns.length && run.left >= columns[column + 1] - 0.003) column++
      const cell = cells.get(column) ?? []
      cell.push(run)
      cells.set(column, cell)
    }
    // A nearby baseline with fewer occupied columns can wrap several cells of the same row.
    const separated = !rowStart || centerY(row) - centerY(rowStart) > height(row) * 1.5
    if (rowNumber < 0 || (cells.size > 1 && (cells.size >= startedColumns || separated)) || (cells.has(0) && separated)) {
      rowNumber++
      rowStart = row
      startedColumns = cells.size
    }
    for (const [column, cell] of cells) {
      result.push({ ...bounds(cell), cell: { table, row: rowNumber, column } })
    }
  }
  return result.sort((a, b) => a.cell!.row - b.cell!.row || a.cell!.column - b.cell!.column || a.top - b.top)
}

export function layoutPdfText<T extends TextRun>(runs: T[], tables: TextBox[]): TextLine<T>[] {
  const seen = new Set<string>()
  const byTable = tables.map((): T[] => [])
  const body: T[] = []
  for (const run of runs) {
    const key = `${run.text}:${Math.round(run.left * 5000)}:${Math.round(run.top * 5000)}`
    if (seen.has(key)) continue
    seen.add(key)
    const x = (run.left + run.right) / 2
    const y = centerY(run)
    const table = tables.findIndex((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
    if (table === -1) body.push(run)
    else byTable[table].push(run)
  }
  const sections: ReadingSection<T>[] = visualRows(body).map((row) => ({
    ...row, lines: [row], segments: lineSegments(row),
  }))
  for (const [index, group] of byTable.entries()) {
    if (group.length) sections.push({ ...tables[index], lines: tableLines(group, index) })
  }
  sections.sort((a, b) => a.top - b.top || a.left - b.left)
  const starts = sections.flatMap(({ segments }) => (segments ?? [])
    .filter(({ left, right }) => left > 0.24 && left < 0.76 && right - left > 0.1)
    .map(({ left }) => left))
  let best = { ordered: sections.flatMap(({ lines }) => lines), score: 0 }
  for (const start of new Set(starts.map((x) => Math.round(x * 350) / 350))) {
    const aligned = starts.filter((x) => Math.abs(x - start) < 0.006)
    if (aligned.length < 3) continue
    const candidate = readAtGutter(sections, Math.min(...aligned))
    if (candidate.score > best.score) best = candidate
  }
  return best.ordered
}

export function comparePdfCarets(a: TextCaret, b: TextCaret): number {
  return a.line - b.line || a.run - b.run || a.offset - b.offset
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const trailingPunctuation = /[([｛（【《「“‘]$/u
const leadingPunctuation = /^[)\],.?!;:、，。？！；：）】》」”’]/u

function wrapSeparator(left: string, right: string): string {
  return /\s$/u.test(left) || /^\s/u.test(right) || cjk.test(left.slice(-1)) || cjk.test(right[0] ?? '') ||
    trailingPunctuation.test(left) || leadingPunctuation.test(right) ? '' : ' '
}

export function runSeparator(previous: TextRun, run: TextRun): string {
  return run.left - previous.right > Math.min(height(previous), height(run)) * 0.12
    ? wrapSeparator(previous.text, run.text) : ''
}

export function selectPdfText<T extends TextRun>(
  lines: TextLine<T>[], first: TextCaret, last: TextCaret, stayInTableColumn = true,
) {
  if (comparePdfCarets(first, last) > 0) [first, last] = [last, first]
  const startCell = lines[first.line]?.cell
  const endCell = lines[last.line]?.cell
  const singleColumn = stayInTableColumn && startCell && endCell &&
    startCell.table === endCell.table && startCell.column === endCell.column
  const parts: { run: T; line: number; start: number; end: number; before: string; text: string }[] = []
  for (let i = first.line; i <= last.line; i++) {
    const line = lines[i]
    if (singleColumn && line.cell?.column !== startCell.column) continue
    for (let j = i === first.line ? first.run : 0; j < line.runs.length; j++) {
      if (i === last.line && j > last.run) break
      const run = line.runs[j]
      const start = i === first.line && j === first.run ? first.offset : 0
      const end = i === last.line && j === last.run ? last.offset : run.text.length
      if (start >= end) continue
      const text = run.text.slice(start, end)
      const previous = parts[parts.length - 1]
      let before = ''
      if (previous?.line === i) before = runSeparator(previous.run, run)
      else if (previous) {
        const prevLine = lines[previous.line]
        const prevCell = prevLine.cell
        const cell = line.cell
        const wrap = wrapSeparator(previous.text, text)
        if (prevCell && cell && prevCell.table === cell.table) {
          before = prevCell.row !== cell.row ? '\n' : prevCell.column !== cell.column ? '\t' : wrap
        } else {
          const gap = line.top - prevLine.bottom
          before = prevCell || cell || gap < -height(line) || gap > height(line) * 0.95 ? '\n' : wrap
        }
      }
      parts.push({ run, line: i, start, end, before, text })
    }
  }
  return parts
}
