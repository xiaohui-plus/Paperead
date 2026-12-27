import type { InkPoint, InkStrokeData } from './pdfInkGeometry'
type Box = {x:number;y:number;w:number;h:number}
const clamp=(v:number,a:number,b:number)=>Math.max(a,Math.min(b,v))
export function inkBox(strokes:InkStrokeData[]):Box|null {
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity
  for(const s of strokes)for(const [x,y] of s.points){left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y)}
  return Number.isFinite(left)?{x:left,y:top,w:right-left,h:bottom-top}:null
}
function orient(a:InkPoint,b:InkPoint,c:InkPoint){return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)}
function segmentIntersects(a:InkPoint,b:InkPoint,c:InkPoint,d:InkPoint){
  if(Math.max(a.x,b.x)<Math.min(c.x,d.x)||Math.max(c.x,d.x)<Math.min(a.x,b.x)||Math.max(a.y,b.y)<Math.min(c.y,d.y)||Math.max(c.y,d.y)<Math.min(a.y,b.y))return false
  return orient(a,b,c)*orient(a,b,d)<=0&&orient(c,d,a)*orient(c,d,b)<=0
}
function inside(p:InkPoint,poly:InkPoint[]){
  let hit=false
  for(let i=0,j=poly.length-1;i<poly.length;j=i++){
    const a=poly[i],b=poly[j]
    if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)hit=!hit
  }
  return hit
}
/** Centerline inclusion or crossing, including sparse legacy line segments. */
export function lassoHits(strokes:InkStrokeData[],polygon:InkPoint[]):boolean {
  if(polygon.length<3)return false
  const stride=Math.max(1,Math.ceil(polygon.length/160))
  const poly=polygon.filter((_,i)=>i%stride===0||i===polygon.length-1)
  const left=Math.min(...poly.map(p=>p.x)),right=Math.max(...poly.map(p=>p.x)),top=Math.min(...poly.map(p=>p.y)),bottom=Math.max(...poly.map(p=>p.y))
  const box=inkBox(strokes)
  if(!box||box.x>right||box.y>bottom||box.x+box.w<left||box.y+box.h<top)return false
  for(const stroke of strokes){
    let prev:InkPoint|null=null
    for(const [x,y] of stroke.points){
      const p={x,y}
      if(inside(p,poly))return true
      if(prev&&Math.max(prev.x,x)>=left&&Math.min(prev.x,x)<=right&&Math.max(prev.y,y)>=top&&Math.min(prev.y,y)<=bottom){
        for(let i=0;i<poly.length;i++)if(segmentIntersects(prev,p,poly[i],poly[(i+1)%poly.length]))return true
      }
      prev=p
    }
  }
  return false
}
/** Group transform clamps to the page, preserving shape, pressure and stroke identity. */
export function moveInk(box:Box,dx:number,dy:number):Box {
  return {...box,x:clamp(box.x+dx,0,1-box.w),y:clamp(box.y+dy,0,1-box.h)}
}
export function scaleInk(box:Box,point:InkPoint,start:InkPoint,width:number,height:number):Box{
  // Uniform scale in physical coordinates with top left anchored.
  const vx=(start.x-box.x)*width,vy=(start.y-box.y)*height
  const d=vx*vx+vy*vy
  if(d<1)return box
  const requested=((point.x-box.x)*width*vx+(point.y-box.y)*height*vy)/d
  const max=Math.min(box.w>0?(1-box.x)/box.w:Infinity,box.h>0?(1-box.y)/box.h:Infinity,8)
  const scale=clamp(requested,Math.min(.2,max),max)
  return {...box,w:box.w*scale,h:box.h*scale}
}
export function transformInk(strokes:InkStrokeData[],from:Box,to:Box):InkStrokeData[]{
  const scale=from.w>1e-8?to.w/from.w:from.h>1e-8?to.h/from.h:1
  return strokes.map(s=>({...s,points:s.points.map(([x,y]):[number,number]=>[clamp(to.x+(x-from.x)*scale,0,1),clamp(to.y+(y-from.y)*scale,0,1)]),width:clamp(s.width*scale,.1,200)}))
}
export function inkRect(strokes:InkStrokeData[]):Box {
  const b=inkBox(strokes)??{x:0,y:0,w:0,h:0}
  const w=Math.max(.004,b.w),h=Math.max(.004,b.h)
  return {x:Math.min(b.x,1-w),y:Math.min(b.y,1-h),w,h}
}
type XY={x:number;y:number}
const dist=(a:XY,b:XY)=>Math.hypot(a.x-b.x,a.y-b.y)
function lineDistance(p:XY,a:XY,b:XY){
 const dx=b.x-a.x,dy=b.y-a.y,t=clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1),0,1)
 return dist(p,{x:a.x+t*dx,y:a.y+t*dy})
}
function simplify(points:XY[],epsilon:number):XY[]{
 if(points.length<=2)return points
 let max=epsilon,index=-1
 for(let i=1;i<points.length-1;i++){const d=lineDistance(points[i],points[0],points[points.length-1]);if(d>max){max=d;index=i}}
 if(index<0)return [points[0],points[points.length-1]]
 return [...simplify(points.slice(0,index+1),epsilon).slice(0,-1),...simplify(points.slice(index),epsilon)]
}
/** Conservative single-stroke geometric fitting, activated only by an explicit hold. */
export function snapInkShape(points:InkPoint[],width:number,height:number):{kind:'line'|'rectangle'|'ellipse'|'triangle';points:InkPoint[]}|null{
 if(points.length<4||width<=0||height<=0)return null
 const stride=Math.max(1,Math.ceil(points.length/256))
 const p=points.filter((_,i)=>i%stride===0||i===points.length-1).map(q=>({x:q.x*width,y:q.y*height}))
 const a=p[0],z=p[p.length-1]
 const minX=Math.min(...p.map(q=>q.x)),maxX=Math.max(...p.map(q=>q.x)),minY=Math.min(...p.map(q=>q.y)),maxY=Math.max(...p.map(q=>q.y))
 const w=maxX-minX,h=maxY-minY,diag=Math.hypot(w,h),length=p.slice(1).reduce((s,q,i)=>s+dist(q,p[i]),0)
 if(diag<22)return null
 const result=(kind:'line'|'rectangle'|'ellipse'|'triangle',pts:XY[])=>({kind,points:pts.map(q=>({x:q.x/width,y:q.y/height}))})
 if(dist(a,z)>.9*diag&&length<1.15*dist(a,z)&&p.every(q=>lineDistance(q,a,z)<Math.max(2.5,diag*.035)))return result('line',[a,z])
 if(Math.min(w,h)<18||dist(a,z)>Math.max(12,diag*.12)||length<diag*1.9)return null
 const cx=(minX+maxX)/2,cy=(minY+maxY)/2
 // Rectangle and triangle: compare samples to straight polygon edges, not just bounding dimensions.
 const centroid={x:cx,y:cy}, corners=[{x:minX,y:minY},{x:maxX,y:minY},{x:maxX,y:maxY},{x:minX,y:maxY}]
 const rectangleError=p.reduce((s,q)=>s+Math.min(...corners.map((c,i)=>lineDistance(q,c,corners[(i+1)%4]))),0)/p.length
 if(rectangleError<Math.max(2,Math.min(w,h)*.045)&&corners.every(c=>p.some(q=>dist(c,q)<diag*.13))&&length<2*(w+h)*1.2)return result('rectangle',[...corners,corners[0]])
 const start=p.reduce((best,q,i)=>dist(q,centroid)>dist(p[best],centroid)?i:best,0)
 const cycle=[...p.slice(start,-1),...p.slice(0,start+1)]
 const vertices=simplify(cycle,diag*.055)
 if(vertices.length===4&&vertices.slice(0,-1).every((q,i)=>dist(q,vertices[(i+1)%3])>diag*.22)&&p.every(q=>Math.min(...vertices.slice(0,-1).map((v,i)=>lineDistance(q,v,vertices[i+1])))<diag*.065))return result('triangle',vertices)
 const radial=p.map(q=>Math.hypot((q.x-cx)/(w/2),(q.y-cy)/(h/2)))
 if(radial.every(r=>r>.68&&r<1.3)&&radial.reduce((s,r)=>s+Math.abs(r-1),0)/radial.length<.13&&length<Math.PI*(w+h)*.64){
  const sectors=new Set(p.map(q=>Math.floor((Math.atan2((q.y-cy)/h,(q.x-cx)/w)+Math.PI)/ (Math.PI/4))%8))
  if(sectors.size>=7)return result('ellipse',Array.from({length:65},(_,i)=>({x:cx+w/2*Math.cos(i*Math.PI/32),y:cy+h/2*Math.sin(i*Math.PI/32)})))
 }
 return null
}
