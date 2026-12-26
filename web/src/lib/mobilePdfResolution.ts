/** Keep canvas backing stores bounded on mobile, without upscaling a half-width
 * desktop comparison canvas to the width of a real phone reading pane. */
export const MOBILE_PDF_MAX_PIXELS = 6_000_000
export const MOBILE_PDF_TABLET_ZOOM_MAX_PIXELS = 8_000_000
export const MOBILE_PDF_MAX_SIDE = 4096

export function mobilePdfPixelRatio(cssWidth:number, aspect:number, screenDpr:number, uiScale=1, tabletZoom=false):number {
  const width = Math.max(1, cssWidth)
  const height = width / Math.max(.05, aspect || .707)
  // Even a 1x desktop-emulated phone or a low-density Android WebView
  // needs supersampling at fit-width: dense two-column paper glyphs are
  // otherwise rasterized at barely a few physical pixels per character.
  // The pixel/side cap still wins for large canvases.
  const desired = Math.max(2,screenDpr*uiScale)
  return Math.min(desired, Math.sqrt((tabletZoom ? MOBILE_PDF_TABLET_ZOOM_MAX_PIXELS : MOBILE_PDF_MAX_PIXELS)/(width*height)),
    MOBILE_PDF_MAX_SIDE/Math.max(width,height))
}

/** The server's page PNG endpoints have a 3200px ceiling. Bucketing makes
 * repeated pinch gestures inexpensive and allows existing disk caching. */
export function mobilePdfRasterUrl(src:string, cssWidth:number, aspect:number, screenDpr:number, uiScale=1, tabletZoom=false):string {
  if (!/\/api\/papers\/[^/?#]+\/(?:translated-page|page)\/\d+\.png(?:\?|$)/.test(src)) return src
  const m=src.match(/[?&]width=(\d+)(?:&|$)/)
  if (!m) return src
  const current=Number(m[1])
  const desired=cssWidth*mobilePdfPixelRatio(cssWidth,aspect,screenDpr,uiScale,tabletZoom)
  const pixelBudget=tabletZoom ? MOBILE_PDF_TABLET_ZOOM_MAX_PIXELS : MOBILE_PDF_MAX_PIXELS
  const ratio=Math.max(.05,aspect || .707)
  const safeMax=Math.min(3200, MOBILE_PDF_MAX_SIDE*Math.min(1,ratio), Math.sqrt(pixelBudget*ratio))
  const buckets=[1800,2000,2200,2400,2600,2800,3200].filter(n=>n<=safeMax)
  const next=buckets.find(n=>n>=desired)??buckets.at(-1)??current
  if (desired<=current*1.05 || next<=current) return src
  return src.replace(/([?&]width=)\d+(?=&|$)/, '$1'+next)
}
