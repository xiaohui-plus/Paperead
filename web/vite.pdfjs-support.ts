import { createRequire } from 'node:module'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Plugin } from 'vite'

// Ship PDF.js's own runtime data as static, on-demand assets. Nothing is
// imported into the application's startup JS or fetched from a third party.
export function pdfjsSupportAssets(): Plugin {
  const require = createRequire(import.meta.url)
  const root = dirname(require.resolve('pdfjs-dist/package.json'))
  const assets = new Map<string, string>()
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    for (const item of readdirSync(join(root, dir), {withFileTypes: true})) {
      if (item.isFile()) assets.set(`pdfjs-support/${dir}/${item.name}`, join(root, dir, item.name))
    }
  }
  assets.set('pdfjs-support/LICENSE', join(root, 'LICENSE'))
  return {
    name: 'paperead-pdfjs-support',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const key = req.url?.split('?')[0].replace(/^\//, '')
        const file = key && assets.get(key)
        if (!file) return next()
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream')
        res.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const [fileName, path] of assets) {
        this.emitFile({type:'asset', fileName, source:readFileSync(path)})
      }
    },
  }
}
