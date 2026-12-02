// 更新进度合并规则的独立断言脚本（无需前端测试框架）。
// 运行：node web/scripts/update-progress.test.mjs
// 覆盖“设置页更新进度条反复横跳”的三类真实场景。
import assert from 'node:assert/strict'
import { mergeInstallProgress as merge } from '../src/lib/updateProgress.ts'

const MB = 78 * 1024 * 1024
let passed = 0

function down(source, pct, total = MB) {
  const downloaded = Math.round((pct / 100) * total)
  return { source, stage: 'downloading', downloaded, total, percent: pct }
}

function step(state, ev) {
  return merge(state, ev)
}

// 1) 后台预下载(background) 必须被丢弃，设置页只见 manual，且单调不跳。
{
  let s = null
  s = step(s, { source: 'manual', stage: 'checking' })
  s = step(s, down('background', 30))
  assert.equal(s.stage, 'checking', '后台事件不能推进设置页状态')
  s = step(s, down('manual', 10))
  s = step(s, down('background', 20))
  s = step(s, down('manual', 40))
  assert.equal(s.percent, 40)
  // 乱序/回退的 manual 事件不回退
  s = step(s, down('manual', 25))
  assert.equal(s.percent, 40, '同一会话下载百分比只进不退')
  passed++
}

// 2) 下载中 total 偶发缺失(0) 不能让进度条消失/百分比丢字。
{
  let s = null
  s = step(s, { source: 'manual', stage: 'checking' })
  s = step(s, down('manual', 20))
  const beforeTotal = s.total
  // 真实形态：已下载若干字节但本次事件没带 total（downloaded>0, total=0）。
  s = step(s, { source: 'manual', stage: 'downloading', downloaded: 2000, total: 0, percent: 0 })
  assert.equal(s.percent, 20, 'total 缺失时百分比保持')
  assert.equal(s.total, beforeTotal, 'total 缺失时沿用上次已知总大小（进度条不消失）')
  s = step(s, down('manual', 35))
  assert.equal(s.percent, 35)
  passed++
}

// 3) 后台下载失败后手动更新接管（从 0 重下）是“新会话”，不能被旧高值卡死。
{
  let s = null
  // wait 转发阶段：total=100 语义
  s = step(s, { source: 'manual', stage: 'checking' })
  s = step(s, { source: 'manual', stage: 'downloading', downloaded: 60, total: 100, percent: 60 })
  assert.equal(s.percent, 60)
  // 接管重下：桌面壳发下载会话重启信号 downloaded=0,total=0
  s = step(s, { source: 'manual', stage: 'downloading', downloaded: 0, total: 0, percent: 0 })
  assert.equal(s.percent, 0, '接管重下应重置为新会话起点')
  s = step(s, down('manual', 3))
  s = step(s, down('manual', 8))
  assert.equal(s.percent, 8, '新会话从 0 连续增长，不被旧 60% 卡死')
  passed++
}

// 4) 阶段不倒流：进入 installing 后不能被下载事件拉回。
{
  let s = null
  s = step(s, { source: 'manual', stage: 'checking' })
  s = step(s, down('manual', 100))
  s = step(s, { source: 'manual', stage: 'installing', message: '正在校验安装包…' })
  assert.equal(s.stage, 'installing')
  s = step(s, down('manual', 20))
  assert.equal(s.stage, 'installing', '安装阶段不会被下载事件拉回')
  s = step(s, { source: 'manual', stage: 'launching' })
  s = step(s, { source: 'manual', stage: 'checking' })
  assert.equal(s.stage, 'launching', '启动阶段不会被检查事件拉回')
  passed++
}

// 5) 正常单路：从检查到下载再到安装，阶段单向推进。
{
  const seq = [
    { source: 'manual', stage: 'checking' },
    down('manual', 0), down('manual', 5), down('manual', 33), down('manual', 77), down('manual', 100),
    { source: 'manual', stage: 'installing' },
    { source: 'manual', stage: 'launching' },
  ]
  let s = null
  const stages = []
  for (const ev of seq) { s = step(s, ev); stages.push(s.stage) }
  assert.deepEqual(stages, [
    'checking', 'downloading', 'downloading', 'downloading', 'downloading', 'downloading',
    'installing', 'launching',
  ])
  passed++
}

// 6) 失败事件始终透传（决定结局，不被过滤）。
{
  let s = step(null, { source: 'manual', stage: 'checking' })
  s = step(s, { source: 'manual', stage: 'failed', message: '下载更新失败：timeout' })
  assert.equal(s.stage, 'failed')
  passed++
}

console.log(`update-progress 合并规则断言全部通过（${passed} 组）`)