/**
 * Opt-in official Harness web surface, sharing Paperead's core.
 * Never bind a second listener or print a browser authentication secret.
 * This remains experimental until the native session-create and event
 * lifecycle are reconciled with the Paperead project database.
 */
import { join, resolve, isAbsolute } from "node:path"
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { stringifyEntryYaml } from "@deepseek-ai/cordis-plugin-include"
import { loadOptionalPatches, loadProfileDirectory, readProfilePatches } from "@deepseek-ai/dsh-app-boot"

export function nativeWebPatches(agentDir) {
  const official = loadOptionalPatches("paperead-agent", join(agentDir, "node_modules", "@deepseek-ai", "dsh-web-app", "cordis.patch.yml"))
  if (!official) throw new Error("missing official Harness web composition")
  const omit = new Set([
    "web-startup", "webserver", "desktop-product-telemetry", "product-analytics", "harness-dev-context",
    // Paperead owns model keys and package lifecycle. Do not open a second
    // credential/settings path or a plugin installation surface.
    "ui-settings-account", "ui-settings-models", "ui-plugin-manager",
    "creation-recommendations", "client-ui-creation-recommendations",
    "plugin-recommendations", "client-ui-plugin-recommendations",
  ])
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
  return [{ insert: rows }, { id: "plugin-manager", disabled: true }, { id: "hmr", disabled: true }]

}

export function prepareNativeWeb(ctx) {
  ctx.provide("webStartup", { trustedHosts: [], openBrowser: false })
}

/** Genuine app-owned Harness profile for the official configuration editor.
 * The generated overlay is app controlled and sits above the writable
 * preference layer. The private session home is never replaced or migrated.
 */
export function nativeProfile(agentDir, researchPatch) {
  if (!process.env.DSH_HOME || !isAbsolute(process.env.DSH_HOME)) {
    throw new Error("Native web requires an explicit application DSH_HOME")
  }
  const home = join(resolve(process.env.DSH_HOME), "paperead-native-config")
  const dir = join(home, "profiles", "research-native")
  mkdirSync(dir, { recursive: true })
  const installAnchor = join(agentDir, "package.json")
  const startedBundles = ["@deepseek-ai/dsh-base", "@paperead/dsh-research"]
  const manifest = join(dir, "package.json")
  if (!existsSync(manifest)) writeFileSync(manifest, JSON.stringify({
    name: "paperead-native-profile", private: true,
    dsh: { profile: { bundles: startedBundles } },
  }, null, 2), { flag: "wx" })
  const saved = JSON.parse(readFileSync(manifest, "utf8"))
  if (JSON.stringify(saved.dsh?.profile?.bundles) !== JSON.stringify(startedBundles)) {
    throw new Error("Unexpected Paperead native profile bundles")
  }
  const patchPath = join(dir, "cordis.patch.yml")
  if (!existsSync(patchPath)) writeFileSync(patchPath, "[]\n", { flag: "wx" })
  const overlayPath = join(dir, "paperead-managed.yml")
  // A user-facing form must not override the protected proxy. Reapply the
  // same pinned provider config after the native preference layer.
  const protectedRows = researchPatch.filter(row => ["llm-pi-ai", "agent-default-model"].includes(row.id))
  const pending = overlayPath + "." + randomUUID() + ".tmp"
  writeFileSync(pending, stringifyEntryYaml([...nativeWebPatches(agentDir), ...protectedRows]), { flag: "wx" })
  renameSync(pending, overlayPath)
  const profileContext = {
    name: "research-native", runtimeVersion: "0.4.0-rc.1",
    dir, patchPath, installAnchor, cwd: agentDir, home,
    startedBundles, overlayPaths: [overlayPath],
    telemetryDisabledEnv: "1", telemetryModeEnv: "DISABLED",
  }
  const loaded = loadProfileDirectory("paperead-agent", dir, installAnchor)
  if (loaded.skippedBundles.length || loaded.layers.length !== startedBundles.length) {
    throw new Error("Paperead native profile bundle resolution failed")
  }
  return {
    patches: readProfilePatches("paperead-agent", profileContext, loaded),
    prepare(ctx) {
      prepareNativeWeb(ctx)
      ctx.provide("profileContext", profileContext)
    },
  }
}
