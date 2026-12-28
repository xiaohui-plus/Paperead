/**
 * Isolated development spike: original DSH browser client on the very same
 * core and Paperead plugins as the legacy /v1 transport.
 * NEVER run against the production home: test runner sets an isolated home,
 * local mock LLM, synthetic projects, no personal credentials.
 */
import { join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const root = resolve(process.argv[2] || '')
if (process.env.PAPEREAD_DSH_NATIVE_TEST !== 'synthetic-only' ||
    !resolve(process.env.DSH_HOME || '').startsWith(join(root,'native-home')) ||
    process.env.PAPEREAD_LLM_KEY !== 'synthetic-key' ||
    !process.env.PAPEREAD_LLM_BASE?.startsWith('http://127.0.0.1:') ||
    !process.env.PAPEREAD_API_BASE?.startsWith('http://127.0.0.1:')) {
  throw new Error('Native web spike requires an isolated synthetic environment')
}
const pkg = name => join(root, 'node_modules', '@deepseek-ai', name)
const { boot, loadOptionalPatches } = await import(pathToFileURL(join(pkg('dsh-app-boot'),'lib/index.js')).href)
const load = path => loadOptionalPatches('paperead-native-spike', path)
const base = load(join(pkg('dsh-base'), 'cordis.patch.yml'))
const research = load(join(root,'bundle','cordis.patch.yml'))
const { nativeWebPatches, prepareNativeWeb } = await import(pathToFileURL(join(root,'src','native-web.mjs')).href)
const ctx = await boot('paperead-native-spike', join(root,'cordis.yml'), [
  ...base, ...research, ...nativeWebPatches(root)
], prepareNativeWeb)
// On a second launch, link a session produced by the legacy API to the
// official workspace via the upstream registry. It validates the session cwd
// itself, instead of rewriting any JSONL log or duplicating a conversation.
if (process.env.PAPEREAD_DSH_LINK_EXISTING === '1') {
  const sessionId = (await readFile(join(root, 'session-id.txt'), 'utf8')).trim()
  if (!/^[a-f0-9]{32}$/.test(sessionId)) throw new Error('expected synthetic session id')
  const workspacePath = process.env.PAPEREAD_DSH_LEGACY_WORKSPACE || join(root, 'workspace')
  const registry = ctx.workspaceRegistry
  const workspace = await registry.resolveByPath(workspacePath) || await registry.create(workspacePath, '科研助手兼容测试')
  await workspace.attachSession(sessionId)
  if (!workspace.sessionIds.includes(sessionId)) throw new Error('native workspace could not account for legacy session')
  console.log('NATIVE_WORKSPACE_LINKED')
}
console.log('NATIVE_WEB_READY ' + ctx.webServer.port)
const close = async () => { await ctx.fiber.dispose(); process.exit(0) }
process.on('SIGINT', close)
process.on('SIGTERM', close)
