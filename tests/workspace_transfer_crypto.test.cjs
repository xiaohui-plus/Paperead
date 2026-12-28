const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const ts = require('../web/node_modules/typescript')
const modules = {}
function load(name) {
  if(modules[name]) return modules[name]
  const source=fs.readFileSync(path.resolve(__dirname,'../web/src/lib/'+name+'.ts'),'utf8')
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const m={exports:{}}
  new Function('module','exports','require',compiled)(m,m.exports,request=>request.startsWith('./')?load(request.slice(2)):require(request))
  modules[name]=m.exports
  return m.exports
}
const protocol=load('syncV2Protocol'), crypto=load('workspaceTransferCrypto')
test('paired device package roundtrip protects file names and bytes',async()=>{
 const group=protocol.newId(), key=protocol.newSecret(), encoder=new TextEncoder(), decoder=new TextDecoder()
 const plain=encoder.encode(JSON.stringify({schema:1,entries:[{path:'hidden paper.md',content:'synthetic private text'}]}))
 const packet=await crypto.sealWorkspacePackage(group,key,plain)
 assert(!decoder.decode(packet).includes('hidden paper.md'))
 assert(!decoder.decode(packet).includes('synthetic private text'))
 assert.deepEqual(new Uint8Array(await crypto.unsealWorkspacePackage(group,key,packet)),plain)
 assert.notDeepEqual(await crypto.sealWorkspacePackage(group,key,plain),packet)
 await assert.rejects(()=>crypto.unsealWorkspacePackage(protocol.newId(),key,packet))
 await assert.rejects(()=>crypto.unsealWorkspacePackage(group,protocol.newSecret(),packet))
 const modified=packet.slice();modified[modified.length-1]^=1
 await assert.rejects(()=>crypto.unsealWorkspacePackage(group,key,modified))
 const modifiedHeader=packet.slice();modifiedHeader['PAPEREAD-WORKSPACE-V1\n'.length]=modifiedHeader['PAPEREAD-WORKSPACE-V1\n'.length]===48?49:48
 await assert.rejects(()=>crypto.unsealWorkspacePackage(group,key,modifiedHeader))
 await assert.rejects(()=>crypto.unsealWorkspacePackage(group,key,new Uint8Array(10)))
 await assert.rejects(()=>crypto.sealWorkspacePackage(group,key,new Uint8Array(crypto.MAX_WORKSPACE_PACKAGE)))
})
