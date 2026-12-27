const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path')
const ts=require('../web/node_modules/typescript')
const filename=path.resolve(__dirname,'../web/src/lib/syncV2Protocol.ts')
const compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const m={exports:{}};new Function('module','exports','require',compiled)(m,m.exports,require)
const p=m.exports
const cred={group:p.newId(),device:p.newId(),verifier:p.newSecret(),key:p.newSecret(),admin:true,lan:[],cloud:p.CLOUD_SYNC}
test('encrypted envelopes reveal no note, authenticate all routing fields and reject altered data',async()=>{
 const op={id:p.newId(),key:'mark:document:mark',kind:'mark',clock:1,actor:cred.device,base:null,value:{note:'private synthetic note'}}
 const wire=await p.encodeEvent(cred,op)
 assert(!JSON.stringify(wire).includes(op.value.note))
 assert.deepEqual(await p.decodeEvent(cred,wire),op)
 await assert.rejects(()=>p.decodeEvent({...cred,key:p.newSecret()},wire))
 await assert.rejects(()=>p.decodeEvent(cred,{...wire,clock:2}))
 const bytes=p.fromBase64(wire.cipher);bytes[bytes.length-1]^=1
 await assert.rejects(()=>p.decodeEvent(cred,{...wire,cipher:p.base64(bytes)}))
})
test('chunk authentication binds document and part so reordering cannot corrupt file',async()=>{
 const raw=new Uint8Array([1,2,3,4,5]),sealed=await p.seal(cred.key,'g:d:hash:0',raw)
 assert.deepEqual(new Uint8Array(await p.unseal(cred.key,'g:d:hash:0',sealed)),raw)
 await assert.rejects(()=>p.unseal(cred.key,'g:d:hash:1',sealed))
})
test('strict LAN candidate validation, stable deterministic ordering',()=>{
 assert(p.allowedLan('http://192.168.4.2:8766'))
 assert(p.allowedLan('http://paperead-desktop.local:8766'))
 assert(!p.allowedLan('http://example.com:8766'))
 assert(!p.allowedLan('http://192.168.1.1:8010'))
 assert(!p.allowedLan('http://192.168.1.1:8766/path'))
 const a={clock:1,actor:'a',id:'a'},b={clock:1,actor:'b',id:'b'}
 assert(p.canApply(a,b));assert(!p.canApply(b,a));assert(!p.canApply(a,a))
})
