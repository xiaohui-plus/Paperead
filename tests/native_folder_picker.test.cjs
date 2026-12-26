const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('../web/node_modules/typescript')

function loadPicker({ desktop = false, bridge = false, host = 'localhost', ua = 'Windows',
  dialog = async () => null, api = async () => ({path: null, cancelled: true}) } = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../web/src/lib/nativeFolderPicker.ts'), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } })
  const exports = {}
  let dialogCalls = [], apiCalls = []
  vm.runInNewContext(outputText, {
    exports,
    window: { location: {hostname: host}, ...(bridge ? {__TAURI_INTERNALS__: {invoke: () => {}}} : {}) },
    navigator: {userAgent: ua},
    require(name) {
      if (name === '@tauri-apps/plugin-dialog') return {open: async (opts) => {dialogCalls.push(opts); return dialog(opts)}}
      if (name === './update') return {isDesktopApp: () => desktop}
      if (name === './researchApi') return {researchApi: {pickNativeFolder: async p => {apiCalls.push(p); return api(p)}}}
      throw new Error(name)
    },
  })
  return {pick: exports.pickNativeFolder, dialogCalls, apiCalls}
}

test('desktop picker selects native folder with the existing root as its start hint', async () => {
  const fixture = 'D:\\Synthetic\\中文目录'
  const desktop = loadPicker({desktop: true, bridge: true, dialog: async () => fixture})
  assert.equal(await desktop.pick('D:\\Old', '选择项目文件夹'), fixture)
  const opts = desktop.dialogCalls[0]
  assert.equal(opts.directory, true)
  assert.equal(opts.multiple, false)
  assert.equal(opts.defaultPath, 'D:\\Old')
  assert.equal(opts.title, '选择项目文件夹')
  assert.equal(desktop.apiCalls.length, 0)
  const cancelled = loadPicker({desktop: true, bridge: true})
  assert.equal(await cancelled.pick(), null)
  assert.equal(cancelled.apiCalls.length, 0)
})

test('local browser opens real OS backend route including simulated desktop UI', async () => {
  const local = loadPicker({desktop: true, bridge: false, host: '127.0.0.1',
    api: async () => ({path:'D:\\Synthetic',cancelled:false})})
  assert.equal(await local.pick('D:\\Old'), 'D:\\Synthetic')
  assert.deepEqual(local.apiCalls, ['D:\\Old'])
  assert.deepEqual(local.dialogCalls, [])
  const cancelled = loadPicker({host:'[::1]'})
  assert.equal(await cancelled.pick(), null)
  assert.equal(cancelled.apiCalls.length, 1)
})

test('remote web and mobile cannot launch desktop backend dialog', async () => {
  for (const fixture of [
    loadPicker({host: 'evil.example'}),
    loadPicker({host: '127.0.0.1', ua: 'Android'}),
    loadPicker({host: 'localhost', ua: 'iPhone'}),
  ]) {
    await assert.rejects(fixture.pick(), /本机桌面客户端/)
    assert.equal(fixture.dialogCalls.length, 0)
    assert.equal(fixture.apiCalls.length, 0)
  }
})

test('concurrent clicks open only one native picker; cancellation releases lock', async () => {
  let release
  const fixture = loadPicker({api: () => new Promise(resolve => {release = resolve})})
  const first = fixture.pick()
  await assert.rejects(fixture.pick(), /已有系统文件夹选择窗口/)
  assert.equal(fixture.apiCalls.length, 1)
  release({path: null,cancelled: true})
  assert.equal(await first, null)
  const second = fixture.pick()
  release({path: 'D:\\Synthetic',cancelled: false})
  assert.equal(await second, 'D:\\Synthetic')
  assert.equal(fixture.apiCalls.length, 2)
})

test('browser API sends an intentional protected POST with only initial path', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../web/src/lib/researchApi.ts'), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } })
  const exports = {}
  const calls=[]
  vm.runInNewContext(outputText, {
    exports, fetch: async (url,init) => {
      calls.push({url,init})
      return {ok: true,json: async () => ({path:'D:\\Synthetic',cancelled:false})}
    },
    URLSearchParams,
  })
  assert.equal((await exports.researchApi.pickNativeFolder('D:\\Old')).path, 'D:\\Synthetic')
  assert.equal(calls[0].url,'/api/research/fs/pick-folder')
  assert.equal(calls[0].init.method,'POST')
  assert.equal(calls[0].init.headers['X-Paperead-Local-Action'],'pick-folder')
  assert.deepEqual(JSON.parse(calls[0].init.body),{path:'D:\\Old'})
})

test('all project entry points no longer render the internal folder browser', () => {
  for (const name of ['CreateProjectDialog','WorkspacePicker','ProjectPage']) {
    const source = fs.readFileSync(path.join(__dirname, '../web/src/research', name+'.tsx'), 'utf8')
    assert.match(source, /pickNativeFolder\(/)
    assert.doesNotMatch(source, /LocalFolderBrowser|setFolderPicker/)
  }
})
