/** Decode only static, dimension-bounded WebP images before PDF embedding.
 * The stored supplement Blob is never replaced; PNG conversion is ephemeral. */
const MAX_SOURCE_PIXELS=30_000_000
const MAX_SOURCE_SIDE=16384
const MAX_OUTPUT_PIXELS=8_000_000
const MAX_OUTPUT_SIDE=4096
const MAX_COMPRESSED_BYTES=15*1024*1024

interface Size{width:number;height:number}
const formatError=()=>new Error('附页 WebP 格式损坏，无法导出')
const asText=(bytes:Uint8Array,at:number,len:number)=>String.fromCharCode(...bytes.subarray(at,at+len))
function dimensions(width:number,height:number):Size{
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1)throw formatError()
  if(width>MAX_SOURCE_SIDE||height>MAX_SOURCE_SIDE||width*height>MAX_SOURCE_PIXELS)
    throw new Error('附页 WebP 像素过大，请缩小图片后再导出')
  return {width,height}
}
export function isWebpImage(bytes:Uint8Array):boolean {
  return bytes.length>=12&&asText(bytes,0,4)==='RIFF'&&asText(bytes,8,4)==='WEBP'
}
/** Validate the RIFF + VP8/VP8L headers before calling a browser image decoder.
 * Check BOTH VP8X canvas and underlying frame dimensions; a lying container
 * cannot bypass the pixel bound. Animated images cannot be represented by PDF. */
export function readWebpSize(bytes:Uint8Array):Size{
  if(!isWebpImage(bytes)||bytes.byteLength>MAX_COMPRESSED_BYTES)throw formatError()
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const end=data.getUint32(4,true)+8
  if(end<20||end!==bytes.byteLength)throw formatError()
  let canvas:Size|undefined,frame:Size|undefined,at=12
  while(at<end){
    if(at+8>end)throw formatError()
    const kind=asText(bytes,at,4),length=data.getUint32(at+4,true),start=at+8
    const next=start+length+(length&1)
    if(next>end||start+length>end)throw formatError()
    if(kind==='ANIM'||kind==='ANMF')throw new Error('动图 WebP 暂不支持 PDF 导出，请先转换成静态图片')
    if(kind==='VP8X'){
      if(canvas||length!==10||at!==12)throw formatError()
      if((bytes[start]&2)!==0)throw new Error('动图 WebP 暂不支持 PDF 导出，请先转换成静态图片')
      const u24=(o:number)=>bytes[o]|bytes[o+1]<<8|bytes[o+2]<<16
      canvas=dimensions(1+u24(start+4),1+u24(start+7))
    }else if(kind==='VP8 '){
      if(frame||length<10||(bytes[start]&1)!==0||bytes[start+3]!==0x9d||bytes[start+4]!==1||bytes[start+5]!==0x2a)throw formatError()
      frame=dimensions(data.getUint16(start+6,true)&0x3fff,data.getUint16(start+8,true)&0x3fff)
    }else if(kind==='VP8L'){
      if(frame||length<5||bytes[start]!==0x2f)throw formatError()
      const packed=data.getUint32(start+1,true)
      if((packed>>>29)!==0)throw formatError()
      frame=dimensions(1+(packed&0x3fff),1+((packed>>>14)&0x3fff))
    }
    at=next
  }
  if(!frame||(canvas&&(canvas.width!==frame.width||canvas.height!==frame.height)))throw formatError()
  return frame
}

export async function webpToPng(bytes:Uint8Array<ArrayBuffer>):Promise<ArrayBuffer>{
  const source=readWebpSize(bytes)
  const scale=Math.min(1,MAX_OUTPUT_SIDE/source.width,MAX_OUTPUT_SIDE/source.height,Math.sqrt(MAX_OUTPUT_PIXELS/(source.width*source.height)))
  const w=Math.max(1,Math.floor(source.width*scale)),h=Math.max(1,Math.floor(source.height*scale))
  const blob=new Blob([bytes],{type:'image/webp'})
  const canvas=document.createElement('canvas')
  canvas.width=w;canvas.height=h
  let bitmap:ImageBitmap|undefined,url:string|undefined,image:HTMLImageElement|undefined
  try{
    const context=canvas.getContext('2d',{alpha:true})
    if(!context)throw new Error('此设备无法转换附页 WebP')
    if(typeof createImageBitmap==='function'){
      bitmap=await createImageBitmap(blob,{resizeWidth:w,resizeHeight:h,resizeQuality:'high',imageOrientation:'none'})
      if(bitmap.width!==w||bitmap.height!==h)throw new Error('附页 WebP 尺寸校验失败')
      context.drawImage(bitmap,0,0,w,h)
    }else{
      // Old WebViews: a Blob URL is local-only and always revoked. The frame
      // has already passed the 30 MP/side check before decoding.
      url=URL.createObjectURL(blob)
      image=new Image()
      image.src=url
      await image.decode()
      if(image.naturalWidth!==source.width||image.naturalHeight!==source.height)throw new Error('附页 WebP 尺寸校验失败')
      context.drawImage(image,0,0,w,h)
    }
    const png=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('附页 WebP 转换失败')),'image/png'))
    if(png.size>40*1024*1024)throw new Error('附页 WebP 转换后的图片过大')
    return await png.arrayBuffer()
  }catch(error){
    if(error instanceof Error&&error.message.startsWith('附页 '))throw error
    throw new Error('无法解码附页 WebP，请更换或转换图片后重试')
  }finally{
    bitmap?.close()
    if(image)image.removeAttribute('src')
    if(url)URL.revokeObjectURL(url)
    canvas.width=0;canvas.height=0
  }
}
