import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const APP_DIR = resolve(import.meta.dirname, '..', 'apps', 'web')
const MIGRATIONS_DIR = '../worker/migrations'
const DATABASE_NAME = 'uni-conf-db'
const LOCAL_D1_DATABASE_ID = '11111111-1111-4111-8111-111111111111'

const args = new Set(process.argv.slice(2))
const isLocal = args.has('--local')
const isRemote = args.has('--remote')

if (isLocal === isRemote) {
  console.error('Usage: node scripts/apply-d1-migrations.mjs --local | --remote')
  process.exit(1)
}

function runCf(cfArgs, options = {}) {
  return execFileSync('pnpm', ['--dir', APP_DIR, 'exec', 'cf', ...cfArgs], {
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  })
}

function parseCfJson(stdout) {
  const trimmed = stdout.trim()
  if (!trimmed) return null
  return JSON.parse(trimmed)
}

function resolveRemoteDatabaseId() {
  const fromEnv = process.env.CLOUDFLARE_D1_DATABASE_ID?.trim()
  if (fromEnv) return fromEnv

  const listed = parseCfJson(
    runCf(['d1', 'list', '--name', DATABASE_NAME, '--fields', 'uuid,name', '--quiet'], { capture: true }),
  )
  const items = Array.isArray(listed) ? listed : Array.isArray(listed?.result) ? listed.result : []
  const existing = items.find(
    (entry) => entry && typeof entry === 'object' && entry.name === DATABASE_NAME && typeof entry.uuid === 'string',
  )
  if (existing) return existing.uuid

  console.error(`D1 database "${DATABASE_NAME}" not found; creating it...`)
  const created = parseCfJson(
    runCf(['d1', 'create', '--name', DATABASE_NAME, '--quiet'], { capture: true }),
  )
  const createdUuid = created?.uuid ?? created?.result?.uuid
  if (typeof createdUuid !== 'string' || !createdUuid) {
    throw new Error(`Failed to resolve UUID after creating D1 database "${DATABASE_NAME}".`)
  }
  return createdUuid
}

if (isLocal) {
  runCf(['d1', 'migrations', 'apply', LOCAL_D1_DATABASE_ID, '--local', '--dir', MIGRATIONS_DIR])
} else {
  const databaseId = resolveRemoteDatabaseId()
  runCf(['d1', 'migrations', 'apply', databaseId, '--dir', MIGRATIONS_DIR])
}
