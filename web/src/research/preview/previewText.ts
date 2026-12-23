export async function fetchPreviewText(url:string, signal?:AbortSignal, max=16*1024*1024):Promise<string> {
  const response=await fetch(url,{signal})
  if(!response.ok) throw new Error('读取失败（HTTP '+response.status+'）')
  const length=Number(response.headers.get('content-length'))
  if(length>max) throw new Error('文本文件过大，请下载查看完整内容。')
  const reader=response.body?.getReader()
  let buffer:Uint8Array
  if(reader){
    const chunks:Uint8Array[]=[];let total=0
    try{
      for(;;){const {done,value}=await reader.read();if(done)break
        total+=value.length;if(total>max){await reader.cancel();throw new Error('文本文件过大，请下载查看完整内容。')}
        chunks.push(value)
      }
    } finally {reader.releaseLock()}
    buffer=new Uint8Array(total);let offset=0
    for(const chunk of chunks){buffer.set(chunk,offset);offset+=chunk.length}
  }else{
    buffer=new Uint8Array(await response.arrayBuffer())
    if(buffer.length>max) throw new Error('文本文件过大，请下载查看完整内容。')
  }
  if(buffer[0]===255&&buffer[1]===254)return new TextDecoder('utf-16le').decode(buffer)
  if(buffer[0]===254&&buffer[1]===255)return new TextDecoder('utf-16be').decode(buffer)
  try {return new TextDecoder('utf-8',{fatal:true}).decode(buffer)}
  catch {
    // Legacy Chinese/Windows CSV and script files commonly have no UTF-8 BOM.
    try{return new TextDecoder('gb18030',{fatal:true}).decode(buffer)}
    catch{return new TextDecoder('windows-1252').decode(buffer)}
  }
}
