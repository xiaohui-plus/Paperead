/**
 * Remote target registry.
 *
 * Owns two things the tool layer should not: where target descriptors live on
 * disk, and what the far side can actually do. Descriptors are declarative
 * (`transport` / `shell` / `scheduler`); the first connection probes the real
 * capabilities and caches the answer, so later calls do not re-pay for it.
 *
 * File: <data dir>/remote-targets.json
 *   { "targets": [ { "id": "lab-gpu", "transport": { "type": "ssh", "host": "gpu01" }, ... } ] }
 * A bare array is accepted too.
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { assertTargetShape, createTransport } from './transport.js'

export const name = 'research-remote-targets'
export const inject = ['tools', 'sandboxPolicy']

const FILE_NAME = 'remote-targets.json'
const PROBE_TTL_MS = 10 * 60 * 1000

/** Where the desktop app keeps user data; mirrors the Python side's rule. */
export function resolveDataDir() {
  const explicit = process.env.PAPEREAD_DATA || process.env.PAPER_REFLOW_DATA
  if (explicit) return resolve(explicit)
  const local = process.env.LOCALAPPDATA
  if (local) return join(local, 'paperead-data')
  return resolve(process.cwd(), 'data')
}

export function targetsFile() {
  const explicit = process.env.PAPEREAD_REMOTE_TARGETS
  if (explicit) return isAbsolute(explicit) ? explicit : resolve(explicit)
  return join(resolveDataDir(), FILE_NAME)
}

/**
 * Read and validate descriptors.
 * A missing file is "not configured yet", not an error; a malformed file is an
 * error with the offending target named, because silently dropping it would
 * make a host appear to not exist.
 */
export async function loadTargets() {
  const file = targetsFile()
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { file, targets: [], missing: true }
    }
    throw new Error(`无法读取目标配置 ${file}：${error.message}`)
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`目标配置 ${file} 不是合法 JSON：${error.message}`)
  }

  const list = Array.isArray(parsed) ? parsed : parsed?.targets
  if (!Array.isArray(list)) {
    throw new Error(`目标配置 ${file} 需要是数组，或形如 {"targets": [...]} 的对象。`)
  }

  const seen = new Set()
  const targets = list.map((item, index) => {
    const target = assertTargetShape(item, index)
    if (seen.has(target.id)) throw new Error(`目标 id 重复：${target.id}`)
    seen.add(target.id)
    return target
  })
  return { file, targets, missing: false }
}

export async function resolveTarget(id) {
  const { targets, file, missing } = await loadTargets()
  if (missing) {
    throw new Error(`还没有配置任何远程目标。请在 ${file} 中写入描述数组；用 remote_targets 查看示例。`)
  }
  if (!id) {
    if (targets.length === 1) return targets[0]
    throw new Error(
      `共有 ${targets.length} 个远程目标，需要指定 target：${targets.map((item) => item.id).join(', ')}。`,
    )
  }
  const found = targets.find((item) => item.id === id)
  if (!found) {
    throw new Error(`没有找到目标 ${id}（已配置：${targets.map((item) => item.id).join(', ') || '无'}）。`)
  }
  return found
}

// Probe results are per-target and cheap enough to keep for the session, but
// a rebuilt cluster or a newly installed rsync should not require a restart.
const probeCache = new Map()

export function clearProbeCache(id) {
  if (id) probeCache.delete(id)
  else probeCache.clear()
}

const EXAMPLE = {
  targets: [
    {
      id: 'lab-gpu',
      description: '实验室 Slurm 集群登录节点',
      transport: { type: 'ssh', host: 'gpu01', user: 'deng', identity: '~/.ssh/id_ed25519' },
      shell: 'auto',
      scheduler: 'auto',
      workdir: '/data/projects',
      dataRoots: ['D:/rawdata'],
      limits: { maxConcurrentJobs: 4, bwlimit: '50M' },
    },
  ],
}

function expandPath(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  if (text === '~') return homedir()
  if (text.startsWith('~/') || text.startsWith('~\\')) return join(homedir(), text.slice(2))
  return text
}

/** Expand `~` once at probe time so descriptors stay portable between hosts. */
function withExpandedIdentity(target) {
  const identity = target.transport?.identity
  if (!identity) return target
  return { ...target, transport: { ...target.transport, identity: expandPath(identity) } }
}

/** Build the live transport for one resolved target, expanding `~` first. */
export function transportForTarget(target) {
  return createTransport(withExpandedIdentity(target))
}

async function probeOne(target, { signal, refresh } = {}) {
  const cached = probeCache.get(target.id)
  if (!refresh && cached && Date.now() - cached.at < PROBE_TTL_MS) return cached.value

  const transport = transportForTarget(target)
  let value
  try {
    value = await transport.probe({ workdir: target.workdir, signal })
  } catch (error) {
    value = {
      ok: false,
      shell: 'unknown',
      os: 'unknown',
      scheduler: 'none',
      capabilities: { rsync: false, slurm: false, pbs: false, tmux: false, nohup: false },
      home: null,
      cwd: null,
      disk: null,
      reason: error.message,
    }
  }
  probeCache.set(target.id, { at: Date.now(), value })
  return value
}

/** Probe entry point for modules that resolve targets themselves. */
export function probeTarget(target, options = {}) {
  return probeOne(target, options)
}

function summarize(target, probe) {
  return {
    id: target.id,
    description: target.description || undefined,
    transport: target.transport.type,
    host: target.transport.host || target.transport.bucket || undefined,
    shell: probe?.shell || target.shell,
    scheduler: probe?.scheduler || target.scheduler,
    workdir: target.workdir || undefined,
    probed: Boolean(probe),
    ok: probe ? probe.ok : undefined,
    reason: probe?.ok === false ? probe.reason : undefined,
    probe: probe || undefined,
  }
}

function renderProbe(probe) {
  if (!probe) return '未探测'
  if (!probe.ok) return `探测失败：${probe.reason || '原因未知'}`
  const caps = Object.entries(probe.capabilities || {})
    .filter(([, enabled]) => enabled)
    .map(([key]) => key)
    .join(',')
  const disk = probe.disk?.freeBytes
    ? ` · 剩余 ${(probe.disk.freeBytes / 1024 ** 3).toFixed(1)} GB`
    : ''
  return `${probe.os} · shell=${probe.shell} · scheduler=${probe.scheduler}${caps ? ` · 可用 ${caps}` : ''}${disk}`
}

export function apply(ctx) {
  const sandboxPolicy = ctx.get('sandboxPolicy')

  // Probing only reads from the far side, so it stays legal in read-only mode;
  // it does open a connection, which the caller asked for explicitly.
  function policyOf(exec) {
    return sandboxPolicy?.resolve({ session: exec?.agent?.session }) || {}
  }

  ctx.tools.register(
    defineTool({
      name: 'remote_targets',
      description:
        'Inspect configured remote targets (lab servers, clusters, object storage) before touching them. action="list" shows descriptors plus cached capabilities; action="probe" connects once and reports the real login shell, scheduler (slurm/pbs/nohup/windows), rsync availability and free disk; action="reload" re-reads the config file after the user edits it. Call this first in any remote workflow so you know whether to use ssh_exec-style commands or scheduler jobs.',
      parameters: {
        action: {
          type: 'string',
          enum: ['list', 'probe', 'reload'],
          description: 'list = configuration and cached capabilities (default); probe = connect and detect; reload = re-read the file.',
        },
        target: { type: 'string', description: 'Target id. Omit to cover every configured target.' },
        refresh: { type: 'boolean', description: 'Ignore the cached probe result and detect again.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          if (value?.missing) {
            return [
              {
                type: 'text',
                text: `还没有配置远程目标。\n配置文件：${value.file}\n\n示例：\n${JSON.stringify(value.example, null, 2)}`,
              },
            ]
          }
          const lines = (value?.targets || []).map((item) => {
            const head = `${item.id}${item.description ? `（${item.description}）` : ''} · ${item.transport} ${item.host || ''}`
            const state = item.probe ? renderProbe(item.probe) : '未探测'
            return `${head}\n    ${state}`
          })
          return [
            {
              type: 'text',
              text: lines.length ? `${lines.join('\n')}\n配置文件：${value.file}` : `配置文件 ${value.file} 里没有目标。`,
            },
          ]
        },
        presentationMeta: (_args, value) => ({
          kind: 'remote_targets',
          action: value?.action ?? 'list',
          count: Array.isArray(value?.targets) ? value.targets.length : 0,
        }),
      },
      async execute(args, exec) {
        const requested = String(args?.action || 'list')
        // reload means "the user just edited the file": drop the cache and
        // detect again, rather than reporting stale capabilities.
        if (requested === 'reload') clearProbeCache()
        const action = requested === 'reload' ? 'probe' : requested

        const { file, targets, missing } = await loadTargets()
        if (missing) {
          return { action: requested, file, targets: [], missing: true, example: EXAMPLE }
        }

        if (action === 'list') {
          if (args?.target) {
            const target = await resolveTarget(args.target)
            return {
              action,
              file,
              missing: false,
              targets: [summarize(target, probeCache.get(target.id)?.value)],
            }
          }
          return {
            action,
            file,
            missing: false,
            targets: targets.map((item) => summarize(item, probeCache.get(item.id)?.value)),
          }
        }

        const refresh = requested === 'reload' || args?.refresh === true
        if (args?.target) {
          const target = await resolveTarget(args.target)
          const probe = await probeOne(target, { signal: exec?.signal, refresh })
          return { action: requested, file, missing: false, targets: [summarize(target, probe)] }
        }

        const probed = []
        for (const item of targets) {
          probed.push(summarize(item, await probeOne(item, { signal: exec?.signal, refresh })))
        }
        return { action: requested, file, missing: false, targets: probed }
      },
      presentCall(args) {
        return {
          card: 'generic',
          kind: 'remote_targets',
          title: '远程目标',
          rawInput: { action: args?.action || 'list', target: args?.target || 'all' },
        }
      },
      presentResult(_args, value) {
        const count = Array.isArray(value?.targets) ? value.targets.length : 0
        return {
          card: 'generic',
          title: `远程目标 · ${value?.action || 'list'}`,
          content: value?.missing ? '尚未配置' : `${count} 个目标`,
        }
      },
    }),
  )

  ctx.on?.('dispose', () => clearProbeCache())
}
