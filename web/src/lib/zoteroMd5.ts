/** MD5 is used only as Zotero's required upload checksum, never for security. */
const shifts=[7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21]
const constants=Array.from({length:64},(_,i)=>Math.floor(Math.abs(Math.sin(i+1))*2**32)>>>0)
export function zoteroMd5(input:Uint8Array):string{
 const length=Math.ceil((input.length+9)/64)*64, padded=new Uint8Array(length)
 padded.set(input);padded[input.length]=128
 const view=new DataView(padded.buffer)
 view.setUint32(length-8,(input.length*8)>>>0,true)
 view.setUint32(length-4,Math.floor(input.length/2**29),true)
 let a0=0x67452301,b0=0xefcdab89,c0=0x98badcfe,d0=0x10325476
 for(let offset=0;offset<length;offset+=64){
  let a=a0,b=b0,c=c0,d=d0
  for(let i=0;i<64;i++){
   let f:number,g:number
   if(i<16){f=(b&c)|(~b&d);g=i}
   else if(i<32){f=(d&b)|(~d&c);g=(5*i+1)%16}
   else if(i<48){f=b^c^d;g=(3*i+5)%16}
   else{f=c^(b|~d);g=(7*i)%16}
   const v=(a+f+constants[i]+view.getUint32(offset+4*g,true))|0,s=shifts[Math.floor(i/16)*4+(i%4)]
   const next=(b+((v<<s)|(v>>>(32-s))))|0
   a=d;d=c;c=b;b=next
  }
  a0=(a0+a)|0;b0=(b0+b)|0;c0=(c0+c)|0;d0=(d0+d)|0
 }
 const out=new DataView(new ArrayBuffer(16));[a0,b0,c0,d0].forEach((v,i)=>out.setUint32(i*4,v>>>0,true))
 return Array.from(new Uint8Array(out.buffer),x=>x.toString(16).padStart(2,'0')).join('')
}
