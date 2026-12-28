import type { InkPoint } from './pdfInkGeometry'
export interface MarkTextRect {left:number;right:number;top:number;bottom:number}
/** Find a nearby text baseline without asking the browser to start a native
 * selection. Underline gestures often start just BELOW glyphs, where native
 * selection fails on Android. Do not snap distant handwriting or columns. */
export function snapPenMark(a:InkPoint,b:InkPoint,width:number,height:number,rows:MarkTextRect[],highlight=false):[InkPoint,InkPoint]|null {
  const low=Math.min(a.x,b.x)*width,high=Math.max(a.x,b.x)*width,y=(a.y+b.y)*height/2
  const span=high-low
  if(span<4 || Math.abs(a.y-b.y)*height>Math.max(14,span*.3))return null
  let best:MarkTextRect|null=null,score=Infinity
  for(const row of rows){
    const h=row.bottom-row.top,overlap=Math.max(0,Math.min(high,row.right)-Math.max(low,row.left))
    if(h<3||overlap<Math.min(4,span*.3))continue
    const baseline=highlight?(row.top+row.bottom)/2:row.bottom+1
    const distance=Math.abs(baseline-y)
    if(distance>Math.max(8,h*.8))continue
    const next=distance+(1-overlap/span)*Math.min(5,h*.2)
    if(next<score){score=next;best=row}
  }
  if(!best)return null
  const base=highlight?(best.top+best.bottom)/2:best.bottom+1
  // Preserve the exact horizontal sweep, including word/column gaps and part
  // words. Only the vertical coordinate is attracted to the nearest baseline.
  const yy=Math.min(1,Math.max(0,base/height))
  return [{x:a.x,y:yy},{x:b.x,y:yy}]
}
