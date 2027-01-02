// 在两个临时 PostgreSQL 集群间演练。仅使用已缓存的镜像；不挂载数据卷、不发布端口、不使用部署设置。
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const work = resolve(root, '.cache', 'recovery')
const image = 'postgres:16-alpine'
const runId = 'st-drill-' + randomUUID().slice(0, 12)
const label = 'swift.qa.recovery=' + runId
const source = runId + '-source',
  target = runId + '-restore'
const docker = (...args) =>
  execFileSync('docker', args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 180000 }).trim()
const arch = process.argv.includes('--build-only')
  ? process.arch === 'arm64'
    ? 'arm64'
    : 'amd64'
  : docker('image', 'inspect', '--format', '{{.Architecture}}', image)
if (!['amd64', 'arm64'].includes(arch)) throw Error('需要本地 amd64 或 arm64 的 PostgreSQL 16 Alpine 镜像')
const dir = join(work, runId)
const build = (cmd, pkg, name) =>
  execFileSync('go', ['-C', 'backend', ...cmd, '-o', join(dir, name), pkg], {
    cwd: root,
    windowsHide: true,
    timeout: 300000,
    stdio: 'inherit',
    env: { ...process.env, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: arch },
  })
mkdirSync(join(dir, 'legacy'), { recursive: true })
mkdirSync(join(dir, 'migrations'))
const migrations = join(root, 'backend', 'migrations')
for (const file of readdirSync(migrations).filter((f) => /^\d{4}_.+\.sql$/.test(f))) {
  copyFileSync(join(migrations, file), join(dir, 'migrations', file))
  if (Number(file.slice(0, 4)) <= 16) copyFileSync(join(migrations, file), join(dir, 'legacy', file))
}
build(['build'], './cmd/migrate', 'migrate')
build(['test', '-c', '-tags', 'backupdrill'], './internal/httpapi', 'recovery.test')
console.log('已生成隔离迁移和恢复测试程序：', runId, arch)
if (process.argv.includes('--build-only')) process.exit(0)
const containers = []
let networkId
try {
  networkId = docker('network', 'create', '--internal', '--label', label, runId)
  for (const [name, db, alias] of [
    [source, 'swift_drill_source', 'source'],
    [target, 'swift_drill_restore', 'restore'],
  ]) {
    const id = docker(
      'run',
      '--rm',
      '-d',
      '--pull=never',
      '--label',
      label,
      '--name',
      name,
      '--network',
      runId,
      '--network-alias',
      alias,
      '--tmpfs',
      '/var/lib/postgresql/data:rw,nosuid,nodev,size=384m',
      '-e',
      'POSTGRES_DB=' + db,
      '-e',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      image,
    )
    containers.push(id)
  }
  for (const name of [source, target]) {
    for (let i = 0; ; i++) {
      try {
        docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres')
        break
      } catch (err) {
        if (i >= 59) throw err
        await delay(500)
      }
    }
  }
  docker('exec', target, 'createdb', '-U', 'postgres', 'swift_drill_clean')
  docker('cp', dir, source + ':/tmp/drill')
  docker('exec', source, 'chmod', '755', '/tmp/drill/migrate', '/tmp/drill/recovery.test')
  console.log(
    docker('exec', source, 'pg_dump', '--version'),
    docker('exec', target, 'pg_restore', '--version'),
  )
  const log = docker(
    'exec',
    '-e',
    'ST_ISOLATED_DRILL=yes',
    source,
    '/tmp/drill/recovery.test',
    '-test.run',
    '^TestBackupRecoveryDrill$',
    '-test.v',
    '-test.timeout',
    '150s',
  )
  console.log(log)
  if (!log.includes('--- PASS: TestBackupRecoveryDrill')) throw Error('演练未运行')
} catch (err) {
  if (err.stdout) console.error(err.stdout.toString())
  console.error('演练失败：', err.message)
  process.exitCode = 1
} finally {
  for (const id of containers) {
    try {
      if (
        !/^[0-9a-f]{64}$/.test(id) ||
        docker('inspect', '--format', '{{index .Config.Labels "swift.qa.recovery"}}', id) !== runId
      )
        throw Error('拒绝停止未确认归属的容器')
      docker('stop', '-t', '5', id)
    } catch (err) {
      console.error('无法清理演练容器', err.message)
      process.exitCode = 1
    }
  }
  if (networkId && /^[0-9a-f]{64}$/.test(networkId)) docker('network', 'rm', networkId)
  console.log('已检查临时资源清理状态：', runId)
}
