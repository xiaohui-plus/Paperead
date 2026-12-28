/** Page-relative handwriting. Perfect Freehand (MIT, pinned in package-lock)
 * supplies stroke outlines. Legacy point-only annotations stay compatible. */
import { getStroke } from 'perfect-freehand'
export interface InkPoint {x:number;y:number;p?:number}
export type InkMode='pressure'|'velocity'|'uniform'
export const INK_PROFILES = ['fountain','ballpoint','pencil','brush','gel','fineliner'] as const
export type InkProfile = typeof INK_PROFILES[number]
export interface InkMetadata {version:1;width:number;height:number;mode:InkMode;pressure?:number[];profile?:InkProfile|null}
export interface InkStrokeData {points:[number,number][];width:number;color:string;opacity:number;ink?:InkMetadata|null}
const clamp=(n:number)=>Math.max(0,Math.min(1,n))
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)
export function validInk(ink:unknown,n:number):InkMetadata|null {
  const x=ink as InkMetadata|null
  if(!x||x.version!==1||!finite(x.width)||!finite(x.height)||x.width<1||x.height<1||x.width>20000||x.height>20000||!['pressure','velocity','uniform'].includes(x.mode))return null
  if(x.profile!=null&&!INK_PROFILES.includes(x.profile))return null
  if(x.mode==='pressure'&&(!Array.isArray(x.pressure)||x.pressure.length!==n||x.pressure.some(p=>!finite(p)||p<0||p>1)))return null
  return x
}
const fmt=(n:number)=>String(Math.round(n*1e7)/1e7)
/** Limit the expensive outline calculation on unusually long uninterrupted
 * gestures, preserving all original samples for persistence and hit testing. */
const MAX_OUTLINE_POINTS=1800
export function smoothInkPath(points:InkPoint[],size:number,geometry:Pick<InkMetadata,'width'|'height'|'mode'|'profile'>,last=true):string {
  if(!points.length||!finite(size)||size<=0||geometry.width<=0||geometry.height<=0)return ''
  // Limit preview work per frame; the original samples are always kept for save/hit tests.
  const step=Math.max(1,Math.ceil(points.length/(last?MAX_OUTLINE_POINTS:640)))
  const subset=step===1?points:points.filter((_,i)=>i%step===0||i===points.length-1)
  // Distinct nib response, not merely different default colors and sizes. The
  // low streamline keeps the actual stylus tip near the display endpoint.
  const profile=geometry.profile
  const style=profile === 'fountain' ? {thinning:.72,smoothing:.39,streamline:.16,cap:true}
    : profile === 'ballpoint' ? {thinning:.12,smoothing:.35,streamline:.12,cap:true}
    : profile === 'pencil' ? {thinning:.52,smoothing:.18,streamline:.1,cap:true}
    : profile === 'brush' ? {thinning:.9,smoothing:.3,streamline:.15,cap:true}
    : profile === 'gel' ? {thinning:.24,smoothing:.56,streamline:.18,cap:true}
    : profile === 'fineliner' ? {thinning:.04,smoothing:.28,streamline:.1,cap:true}
    : {thinning:.55,smoothing:.56,streamline:.42,cap:true}
  const input=subset.map(p=>{let pressure=finite(p.p)?clamp(p.p):.5
    if(profile==='fountain')pressure=Math.sqrt(pressure)
    if(profile==='brush')pressure=Math.pow(pressure,.65)
    if(profile==='pencil')pressure=clamp(pressure*.82+.09+.055*Math.sin(p.x*geometry.width*1.31+p.y*geometry.height*.71))
    return [p.x*geometry.width,p.y*geometry.height,pressure]
  })
  const outline=getStroke(input,{size,thinning:geometry.mode==='uniform'?0:style.thinning,smoothing:style.smoothing,streamline:style.streamline,simulatePressure:geometry.mode==='velocity',last:profile?true:last,start:{cap:style.cap},end:{cap:style.cap}})
  if(!outline.length)return ''
  const mapped=outline.map(p=>[p[0]/geometry.width,p[1]/geometry.height])
  // Filled closed spline interpolated through the outline, not a variable-width
  // stroke on a polyline. Page-relative coordinates scale naturally when zooming.
  const start=mapped[0],end=mapped[mapped.length-1]
  let d=`M${fmt((start[0]+end[0])/2)},${fmt((start[1]+end[1])/2)}`
  for(let i=0;i<mapped.length;i++){
    const a=mapped[i],b=mapped[(i+1)%mapped.length]
    d+=`Q${fmt(a[0])},${fmt(a[1])} ${fmt((a[0]+b[0])/2)},${fmt((a[1]+b[1])/2)}`
  }
  return d+'Z'
}
export function savedInkPath(stroke:InkStrokeData):string|null {
  const ink=validInk(stroke.ink,stroke.points.length)
  if(!ink)return null
  return smoothInkPath(stroke.points.map(([x,y],i)=>({x,y,p:ink.pressure?.[i]})),stroke.width,ink,true)||null
}
const equal=(a:InkPoint,b:InkPoint)=>Math.abs(a.x-b.x)<1e-9&&Math.abs(a.y-b.y)<1e-9
const mix=(a:InkPoint,b:InkPoint,t:number):InkPoint=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,...(a.p!=null&&b.p!=null?{p:a.p+(b.p-a.p)*t}:{})})
/** Clip continuous centerline segments against an eraser circle. Old sample-only
 * erasers skipped fast, sparse strokes. Splitting interpolates hardware pressure. */
const boundsCache=new WeakMap<InkStrokeData,[number,number,number,number]>()
function strokeBounds(stroke:InkStrokeData):[number,number,number,number]{
  const cached=boundsCache.get(stroke);if(cached)return cached
  const box:[number,number,number,number]=[Infinity,Infinity,-Infinity,-Infinity]
  for(const [x,y] of stroke.points){box[0]=Math.min(box[0],x);box[1]=Math.min(box[1],y);box[2]=Math.max(box[2],x);box[3]=Math.max(box[3],y)}
  boundsCache.set(stroke,box);return box
}
export function eraseInkStroke(stroke:InkStrokeData,center:InkPoint,width:number,height:number,radius:number,mode:'pixel'|'stroke'):InkStrokeData[] {
  const ink=validInk(stroke.ink,stroke.points.length)
  const scale=ink?Math.sqrt(width/ink.width*height/ink.height):1
  const rr=Math.max(0,radius)+Math.max(0,stroke.width)*scale/2
  const bounds=strokeBounds(stroke)
  if(center.x<bounds[0]-rr/width||center.x>bounds[2]+rr/width||center.y<bounds[1]-rr/height||center.y>bounds[3]+rr/height)return [stroke]
  const pts=stroke.points.map(([x,y],i)=>({x,y,p:ink?.pressure?.[i]}))
  const inside=(p:InkPoint)=>Math.hypot((p.x-center.x)*width,(p.y-center.y)*height)<rr
  if(pts.length===0)return [stroke]
  if(pts.length===1)return inside(pts[0])?[]:[stroke]
  let touched=false,run:InkPoint[]=[],runs:InkPoint[][]=[]
  const flush=()=>{if(run.length)runs.push(run);run=[]}
  const append=(p:InkPoint)=>{if(!run.length||!equal(run[run.length-1],p))run.push(p)}
  for(let i=1;i<pts.length;i++){
    const a=pts[i-1],b=pts[i],ax=(a.x-center.x)*width,ay=(a.y-center.y)*height,dx=(b.x-a.x)*width,dy=(b.y-a.y)*height
    const A=dx*dx+dy*dy,B=2*(ax*dx+ay*dy),C=ax*ax+ay*ay-rr*rr
    let cuts=[0,1]
    const discriminant=B*B-4*A*C
    if(A>1e-12&&discriminant>0){const root=Math.sqrt(discriminant);for(const t of [(-B-root)/(2*A),(-B+root)/(2*A)])if(t>1e-9&&t<1-1e-9)cuts.push(t)}
    cuts.sort((x,y)=>x-y)
    for(let j=1;j<cuts.length;j++){
      const from=cuts[j-1],to=cuts[j]
      if(inside(mix(a,b,(from+to)/2))){touched=true;flush();if(mode==='stroke')return []}
      else {append(mix(a,b,from));append(mix(a,b,to))}
    }
  }
  flush()
  if(!touched)return [stroke]
  return runs.filter(x=>x.length>0).map(run=>({...stroke,points:run.map(p=>[p.x,p.y]),...(ink?{ink:{...ink,...(ink.mode==='pressure'?{pressure:run.map(p=>clamp(p.p??.5))}:{})}}:{})}))
}
