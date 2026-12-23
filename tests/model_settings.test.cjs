// Run with node --test tests/model_settings.test.cjs after web dependencies are installed.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('../web/node_modules/esbuild')

const [bundle] = buildSync({
  stdin: {
    contents: "export * from './settings'; export * from './settingsSync'",
    resolveDir: path.resolve(__dirname, '../web/src/lib'),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
}).outputFiles

function browser(fetch) {
  const data = new Map()
  const localStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  }
  const mod = { exports: {} }
  new Function('module', 'localStorage', 'window', 'fetch', bundle.text)(
    mod, localStorage, { location: { search: '' } }, fetch,
  )
  return { ...mod.exports, data }
}

const profile = {
  id: 'a', model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com/v1',
  kind: 'answer', provider: 'deepseek', label: 'Flash', keyRef: 'stored:model:a',
  keyConfigured: true, keySource: 'file',
}
const payload = { settings: { version: 2, active: { answer: 'a' }, models: [profile] } }

test('file settings supersede stale cached keys without writing them back', async () => {
  const calls = []
  const app = browser(async (url, init) => {
    calls.push(init.method ?? 'GET')
    return Response.json(payload)
  })
  app.data.set('paperead.models', JSON.stringify({ models: [{ apiKey: 'stale-value' }] }))
  assert.equal(await app.restoreModelSettings(), true)
  assert.deepEqual(calls, ['GET'])
  assert.ok(!app.data.get('paperead.models').includes('stale-value'))
  const answer = app.answerModel()
  assert.equal(app.keyStatus(answer), '已配置 · 配置文件')
  assert.equal(app.keyStatus({ ...answer, keySource: 'environment' }), '已配置 · 环境变量')
  assert.equal(app.editedKey(answer, profile.baseUrl + '/', '   '), profile.keyRef)
  assert.equal(app.editedKey(answer, 'https://different.invalid', ''), '')
  assert.equal(app.editedKey(answer, profile.baseUrl, ' new-test-key '), 'new-test-key')
  assert.equal(app.isModelReady({ ...answer, keyConfigured: false }), false)
})

test('a replacement is sent once and only the reference is cached', async () => {
  const app = browser(async (url, init) => {
    assert.equal(init.method, 'PUT')
    assert.equal(JSON.parse(init.body).settings.models[0].apiKey, 'new-test-key')
    return Response.json(payload)
  })
  const next = { ...payload.settings, models: [{ ...profile, apiKey: 'new-test-key' }] }
  const saved = await app.saveModelSettings(next)
  assert.equal(saved.models[0].apiKey, profile.keyRef)
  assert.ok(!app.data.get('paperead.models').includes('new-test-key'))
})

test('failed saves leave the last usable selection intact', async () => {
  const app = browser(async () => Response.json({ detail: '保存失败' }, { status: 400 }))
  const previous = JSON.stringify(payload.settings)
  app.data.set('paperead.models', previous)
  await assert.rejects(app.saveModelSettings(payload.settings), /保存失败/)
  assert.equal(app.data.get('paperead.models'), previous)
})
