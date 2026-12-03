import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutPdfText, selectPdfText } from '../src/lib/pdfSelectionLayout.ts'

const run = (text, left, top, width, height = 0.018) => ({
  text, left, top, right: left + width, bottom: top + height,
})

test('reads a spanning heading, then the left column, then the right column', () => {
  const layout = layoutPdfText([
    run('Across both columns', 0.14, 0.08, 0.72),
    ...[0, 1, 2, 3].flatMap((i) => [
      run(`R${i}`, 0.52, 0.17 + i * 0.04, 0.43),
      run(`L${i}`, 0.06, 0.17 + i * 0.04, 0.455),
    ]),
  ], [])
  assert.deepEqual(layout.map((line) => line.runs[0].text), [
    'Across both columns', 'L0', 'L1', 'L2', 'L3', 'R0', 'R1', 'R2', 'R3',
  ])
  assert.deepEqual(selectPdfText(layout, { line: 3, run: 0, offset: 2 }, { line: 1, run: 0, offset: 1 })
    .map((part) => part.text), ['0', 'L1', 'L2'])
})

test('keeps wrapped table cells together and supports selecting down one column', () => {
  const layout = layoutPdfText([
    ...[0, 1, 2].flatMap((i) => [
      run(`URL${i}`, 0.72, 0.2 + i * 0.08, 0.19),
      run(`Name${i}`, 0.08, 0.2 + i * 0.08, 0.08),
      run(`Description${i}`, 0.24, 0.2 + i * 0.08, 0.25),
      run(`wrap${i}`, 0.24, 0.226 + i * 0.08, 0.19),
    ]),
    run('continued name', 0.08, 0.224, 0.12),
  ], [{ left: 0.07, top: 0.19, right: 0.94, bottom: 0.43 }])
  assert.deepEqual(layout.map((line) => line.runs[0].text), [
    'Name0', 'continued name', 'Description0', 'wrap0', 'URL0', 'Name1', 'Description1', 'wrap1', 'URL1',
    'Name2', 'Description2', 'wrap2', 'URL2',
  ])
  const parts = selectPdfText(layout, { line: 2, run: 0, offset: 0 }, { line: 7, run: 0, offset: 5 })
  assert.deepEqual(parts.map((part) => [part.before, part.text]), [
    ['', 'Description0'], [' ', 'wrap0'], ['\n', 'Description1'], [' ', 'wrap1'],
  ])
})

test('keeps a slightly overfull left line in its column and reads the page number before both columns', () => {
  const runs = [
    run('6', 0.91, 0.03, 0.01),
    ...[0, 1, 2, 3].flatMap((i) => [
      run(`L${i}`, 0.06, 0.17 + i * 0.04, i === 1 ? 0.47 : 0.43),
      run(`R${i}`, 0.52, 0.17 + i * 0.04, 0.43),
    ]),
  ]
  assert.deepEqual(layoutPdfText(runs, []).map((line) => line.runs[0].text), [
    '6', 'L0', 'L1', 'L2', 'L3', 'R0', 'R1', 'R2', 'R3',
  ])
})

test('does not duplicate painted glyphs or put spaces between adjacent Chinese characters', () => {
  const first = run('论', 0.1, 0.2, 0.02)
  const layout = layoutPdfText([first, { ...first }, run('文', 0.12, 0.2, 0.02)], [])
  const parts = selectPdfText(layout, { line: 0, run: 0, offset: 0 }, { line: 0, run: 1, offset: 1 })
  assert.equal(parts.map(({ before, text }) => before + text).join(''), '论文')
})

test('keeps a glyph-by-glyph abstract together above genuine columns on the first page', () => {
  const sentence = '然而其在肝细胞癌中的功能仍存在争议。'
  const abstract = Array.from({ length: 6 }, (_, i) =>
    [...sentence.repeat(2)].map((character, j) => run(
      character, 0.1 + 0.0165 * j + (j >= 12 ? 0.0045 : 0), 0.24 + 0.026 * i, 0.016,
    )),
  )
  const layout = layoutPdfText([
    run('Paper title', 0.10, 0.12, 0.56, 0.04),
    ...abstract.flat(),
    ...[0, 1, 2, 3].flatMap((i) => [
      run(`affiliation R${i}`, 0.51, 0.62 + 0.03 * i, 0.37),
      run(`affiliation L${i}`, 0.10, 0.62 + 0.03 * i, 0.36),
    ]),
  ], [])
  assert.deepEqual(layout.map((line) => line.runs.map(({ text }) => text).join('')), [
    'Paper title', ...Array(6).fill(sentence.repeat(2)),
    'affiliation L0', 'affiliation L1', 'affiliation L2', 'affiliation L3',
    'affiliation R0', 'affiliation R1', 'affiliation R2', 'affiliation R3',
  ])
  const start = { line: 2, run: 0, offset: 0 }
  const end = { line: 2, run: sentence.length - 1, offset: 1 }
  assert.equal(selectPdfText(layout, end, start).map(({ before, text }) => before + text).join(''), sentence)
})

test('keeps raised and lowered affiliation marks with the authors on the same line', () => {
  const lines = layoutPdfText([
    run('1', 0.1485, 0.3697, 0.0034, 0.0123),
    run('作者甲', 0.0958, 0.3725, 0.0527, 0.0176),
    run('，2', 0.1519, 0.3768, 0.0209, 0.0123),
    run('作者乙', 0.2114, 0.3725, 0.0527, 0.0176),
    run('下一行', 0.0958, 0.399, 0.0527, 0.0176),
  ], [])
  assert.deepEqual(lines.map((line) => line.runs.map(({ text }) => text).join('')), [
    '作者甲1，2作者乙', '下一行',
  ])
})
