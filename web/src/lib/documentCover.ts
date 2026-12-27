/** Local document covers. No remote resources are fetched for Markdown. */
import type { PDFPageProxy } from 'pdfjs-dist'

const WIDTH = 640
const HEIGHT = 880

function inlineText(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/\x60/g, '')
    .trim()
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = []
  let line = ''
  const tokens = text.match(/[\u3400-\u9fff]|[^\s\u3400-\u9fff]+|\s+/gu) || []
  for(const token of tokens) {
    if (ctx.measureText(line + token).width <= width) { line += token; continue }
    if (line.trim()) lines.push(line.trimEnd())
    line = ''
    if (ctx.measureText(token).width <= width) { line = token.trimStart(); continue }
    for (const character of token) {
      if (line && ctx.measureText(line + character).width > width) { lines.push(line); line = '' }
      line += character
    }
  }
  if (line.trim()) lines.push(line.trimEnd())
  return lines
}

export async function renderMarkdownCover(text: string, title: string): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  ctx.textBaseline = 'top'
  const x = 44, maxWidth = WIDTH - x * 2
  let y = 52
  const draw = (value: string, size: number, weight: number, color: string, family = '"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif') => {
    ctx.font = weight + ' ' + size + 'px ' + family
    ctx.fillStyle = color
    for (const line of wrap(ctx, value, maxWidth)) {
      if (y + size > HEIGHT - 32) return
      ctx.fillText(line, x, y)
      y += Math.ceil(size * 1.46)
    }
  }
  draw(inlineText(title) || 'Markdown', 38, 700, '#192331')
  y += 12
  ctx.fillStyle = '#e0e5eb'
  ctx.fillRect(x, y, maxWidth, 2)
  y += 25
  const source = text.slice(0, 12000).replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/, '')
  let inCode = false, titleSkipped = false
  for (const raw of source.split(/\r?\n/)) {
    if (y > HEIGHT - 35) break
    const line = raw.trim()
    if (/^(?:\x60{3,}|~{3,})/.test(line)) { inCode = !inCode; y += 8; continue }
    if (!line) { y += 12; continue }
    if (inCode) { draw(raw.slice(0, 240), 18, 400, '#46536a', 'Consolas,monospace'); continue }
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line)
    if (heading) {
      const value = inlineText(heading[2])
      if (!titleSkipped && heading[1].length === 1 && value === inlineText(title)) { titleSkipped = true; continue }
      y += 10
      draw(value, heading[1].length < 3 ? 27 : 23, 650, '#26394c')
      y += 5
      continue
    }
    if (/^[-*_]{3,}$/.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) continue
    const value = inlineText(line.replace(/^>\s*/, '').replace(/^[-*+]\s+/, '• '))
    if (value) draw(value.slice(0, 1000), 22, 400, '#394452')
  }
  return new Promise(resolve => canvas.toBlob(resolve, 'image/webp', .88))
}

export async function renderPdfCover(page: PDFPageProxy): Promise<Blob | null> {
  const unit = page.getViewport({scale:1})
  const view = page.getViewport({scale:Math.min(WIDTH / unit.width, 980 / unit.height)})
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(view.width))
  canvas.height = Math.max(1, Math.ceil(view.height))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  await page.render({canvas,canvasContext:ctx,viewport:view}).promise
  return new Promise(resolve => canvas.toBlob(resolve,'image/webp',.88))
}

export async function renderPdfBlobCover(blob: Blob): Promise<Blob | null> {
  const { pdfjs } = await import('react-pdf')
  const { default: worker } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = worker
  const url = URL.createObjectURL(blob)
  const task = pdfjs.getDocument({url,isEvalSupported:false,disableAutoFetch:true,disableStream:true})
  task.onPassword = () => { void task.destroy() }
  try {
    const pdf = await task.promise
    return await renderPdfCover(await pdf.getPage(1))
  } finally {
    await task.destroy().catch(()=>undefined)
    URL.revokeObjectURL(url)
  }
}
