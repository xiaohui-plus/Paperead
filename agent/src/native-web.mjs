/**
 * Opt-in official Harness web surface, sharing Paperead's core.
 * Never bind a second listener or print a browser authentication secret.
 * This remains experimental until the native session-create and event
 * lifecycle are reconciled with the Paperead project database.
 */
import { join } from "node:path"
import { loadOptionalPatches } from "@deepseek-ai/dsh-app-boot"

export function nativeWebPatches(agentDir) {
  const official = loadOptionalPatches("paperead-agent", join(agentDir, "node_modules", "@deepseek-ai", "dsh-web-app", "cordis.patch.yml"))
  if (!official) throw new Error("missing official Harness web composition")
  const omit = new Set(["web-startup", "webserver", "desktop-product-telemetry", "product-analytics", "harness-dev-context"])
  const rows = official.flatMap(p => p.insert || []).filter(row => !omit.has(row.id))
  for (const row of rows) {
    if (row.id === "web-runtime") {
      delete row.inject
      row.config = { printUrl: false, openBrowser: false, surfaceContext: false }
    }
    if (row.id === "connection") {
      delete row.inject
      row.config = { trustedHosts: [] }
    }
  }
  return [{ insert: rows }]
}

export function prepareNativeWeb(ctx) {
  ctx.provide("webStartup", { trustedHosts: [], openBrowser: false })
}
