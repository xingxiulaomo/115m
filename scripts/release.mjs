/**
 * 发版打包：build（无 sourcemap）→ wxt zip → 版本同步到 release/ → 只保留最近 3 个版本
 * 用法：pnpm zip
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

const KEEP = 3
const releaseDir = resolve(process.cwd(), 'release')

const fail = (m) => { console.error(`[release] ❌ ${m}`); process.exit(1) }
const run = (cmd, args, label) => {
  const r = spawnSync(cmd, args, { shell: true, stdio: 'inherit', env: { ...process.env, RELEASE: '1' } })
  if (r.status !== 0) fail(`${label} 失败 (exit ${r.status})`)
}

const cmp = (a, b) => {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** 只保留最近 KEEP 个版本的压缩包与说明文本 */
function prune() {
  if (!existsSync(releaseDir)) return
  const versions = readdirSync(releaseDir)
    .map(f => /^115m-v(.+)\.zip$/.exec(f)?.[1])
    .filter(Boolean)
    .sort(cmp)
    .reverse()

  for (const v of versions.slice(KEEP)) {
    for (const f of [`115m-v${v}.zip`, `release-notes-v${v}.txt`]) {
      const p = resolve(releaseDir, f)
      if (existsSync(p)) {
        rmSync(p, { force: true })
        console.log(`[release] 清理旧版本 ${f}`)
      }
    }
  }
  console.log(`[release] release/ 保留版本：${versions.slice(0, KEEP).join(', ') || '无'}`)
}

run('pnpm', ['build'], 'build')
run('pnpm', ['exec', 'wxt', 'zip'], 'zip')
run('node', ['scripts/sync-manifest-version.mjs'], 'sync')
prune()
console.log('[release] ✅ done')
