import type {
  RemoteRuleSetSourceOverrideTarget,
  RuleSetBehavior,
  RuleSetCatalog,
  RuleSetCatalogItem,
  RuleSetCatalogItemSource,
  RuleSetCatalogSnapshot,
  RuleSetFormat,
  UnmatchedTrafficPolicy,
} from '@uni-conf/types'
import { isPlainRecord } from '@uni-conf/shared'
import { bundledRuleSetCatalogSnapshot } from '../generated/rule-set-catalogs'
import { bundledRuleSetCatalogDefinitions } from '../generated/rule-set-catalogs/definitions'
import { readResponseTextLimited, safeRemoteFetch } from './safe-remote-fetch'
import type { Env } from '../types'

const CATALOG_CACHE_KEY = 'rule-set-catalogs:v4'
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000
const KNOWN_EXT_RE = /\.(?:ya?ml|json|list|txt|srs|mrs)$/i

interface CatalogDefinition {
  id: string; name: string; repositoryUrl: string; branch: string; defaultSourceId: string
  ignoredIds?: string[]
  sources: Array<{
    id: string; repositoryUrl?: string; branch?: string; path: string; include: string[]
    default?: boolean; format: RuleSetFormat; behavior: RuleSetBehavior; nativeFor: RemoteRuleSetSourceOverrideTarget[]
  }>
  defaults: CatalogMapping
  mappings: CatalogMapping[]
  overrides?: Record<string, {
    name?: string
    sources?: Array<{
      id: string; repositoryUrl: string; branch: string; path: string
      format: RuleSetFormat; behavior: RuleSetBehavior
      nativeFor?: RemoteRuleSetSourceOverrideTarget[]; default?: boolean
    }>
  }>
}

interface CatalogMapping {
  ids?: string[]; match?: string[]; category?: string; target?: string
  provisioning?: RuleSetCatalogItem['provisioning']; sortOrder?: number
  activeForUnmatchedPolicies?: UnmatchedTrafficPolicy[]
}

const bundledSnapshot = bundledRuleSetCatalogSnapshot
const currentCatalogIds = bundledSnapshot.catalogs.map(c => c.id).sort()

export async function getRuleSetCatalogSnapshot(kv?: KVNamespace): Promise<RuleSetCatalogSnapshot> {
  if (!kv) return bundledSnapshot
  try {
    const cached = await kv.get<RuleSetCatalogSnapshot>(CATALOG_CACHE_KEY, 'json')
    if (!isPlainRecord(cached) || cached.schemaVersion !== 1 || typeof cached.generatedAt !== 'string' || !Array.isArray(cached.catalogs) || cached.catalogs.length === 0) {
      return bundledSnapshot
    }
    const ids = (cached as unknown as RuleSetCatalogSnapshot).catalogs.map(c => c.id).sort()
    return ids.length === currentCatalogIds.length && ids.every((id, i) => id === currentCatalogIds[i])
      ? (cached as unknown as RuleSetCatalogSnapshot)
      : bundledSnapshot
  } catch {
    return bundledSnapshot
  }
}

export async function refreshRuleSetCatalogSnapshot(
  env: Pick<Env, 'KV'>,
  fetcher: typeof fetch = fetch,
): Promise<RuleSetCatalogSnapshot> {
  const definitions = bundledRuleSetCatalogDefinitions.map(d => structuredClone(d)) as unknown as CatalogDefinition[]
  const catalogs: RuleSetCatalog[] = []
  for (const definition of definitions) catalogs.push(await scanCatalog(definition, fetcher))
  const snapshot: RuleSetCatalogSnapshot = { schemaVersion: 1, generatedAt: new Date().toISOString(), catalogs }
  await env.KV.put(CATALOG_CACHE_KEY, JSON.stringify(snapshot))
  return snapshot
}

export async function refreshRuleSetCatalogSnapshotIfDue(
  env: Pick<Env, 'KV'>,
  nowMs = Date.now(),
  fetcher: typeof fetch = fetch,
): Promise<RuleSetCatalogSnapshot | null> {
  const current = await getRuleSetCatalogSnapshot(env.KV)
  if (current !== bundledSnapshot) {
    const generatedAt = Date.parse(current.generatedAt)
    if (Number.isFinite(generatedAt) && nowMs - generatedAt < REFRESH_INTERVAL_MS) return null
  }
  return refreshRuleSetCatalogSnapshot(env, fetcher)
}

async function scanCatalog(definition: CatalogDefinition, fetcher: typeof fetch): Promise<RuleSetCatalog> {
  const repo = parseGitHubRepository(definition.repositoryUrl)
  const branch = await fetchGitHubJson<{ commit?: { sha?: string } }>(
    fetcher,
    `https://api.github.com/repos/${repo.owner}/${repo.name}/branches/${encodeURIComponent(definition.branch)}`,
  )
  const items = new Map<string, RuleSetCatalogItem>()

  for (const source of definition.sources) {
    const srcRepoUrl = source.repositoryUrl ?? definition.repositoryUrl
    const srcRepo = parseGitHubRepository(srcRepoUrl)
    const srcBranch = source.branch ?? definition.branch
    const contents = await fetchGitHubJson<{ type?: string; name?: string; path?: string } | Array<{ type?: string; name?: string; path?: string }>>(
      fetcher,
      `https://api.github.com/repos/${srcRepo.owner}/${srcRepo.name}/contents/${encodePath(source.path)}?ref=${encodeURIComponent(srcBranch)}`,
    )
    const entries = Array.isArray(contents) ? contents : contents.type === 'file' ? [contents] : []
    if (entries.length === 0) throw new Error(`${definition.id}:${source.path} does not contain files`)

    for (const entry of entries) {
      if (entry.type !== 'file' || !entry.name || !entry.path || !matchesAny(entry.name, source.include) || !KNOWN_EXT_RE.test(entry.name)) continue
      const filename = entry.name.replace(KNOWN_EXT_RE, '')
      const id = normalizeCatalogItemId(filename)
      if (!id || definition.ignoredIds?.includes(id)) continue
      const item = items.get(id) ?? createCatalogItem(definition, id, filename)
      item.sources.push(createCatalogSource(
        srcRepoUrl, srcBranch, source.id, entry.path, source.format, source.behavior, source.nativeFor,
        source.default ?? source.id === definition.defaultSourceId,
      ))
      items.set(id, item)
    }
  }

  for (const [id, override] of Object.entries(definition.overrides ?? {})) {
    if (definition.ignoredIds?.includes(id)) continue
    const existing = items.get(id)
    if (!existing && !override.sources?.length) continue
    const item = existing ?? createCatalogItem(definition, id)
    if (override.name) item.name = override.name
    for (const src of override.sources ?? []) {
      const next = createCatalogSource(
        src.repositoryUrl, src.branch, src.id, src.path, src.format, src.behavior, src.nativeFor ?? [], src.default !== false,
      )
      if (next.default) for (const prev of item.sources) prev.default = false
      item.sources.push(next)
    }
    items.set(id, item)
  }

  const catalogItems = [...items.values()]
    .map((item) => {
      if (!item.sources.some(s => s.default) && item.sources[0]) item.sources[0].default = true
      item.sources = item.sources.filter(s => s.default || s.nativeFor.length > 0)
      return item
    })
    .sort((a, b) => (a.sortOrder ?? 900) - (b.sortOrder ?? 900) || a.id.localeCompare(b.id))
  if (catalogItems.length === 0) throw new Error(`${definition.id} did not produce any rule sets`)
  return {
    id: definition.id, name: definition.name, repositoryUrl: definition.repositoryUrl,
    branch: definition.branch, commitSha: branch.commit?.sha, syncedAt: new Date().toISOString(), items: catalogItems,
  }
}

function createCatalogItem(definition: CatalogDefinition, id: string, name?: string): RuleSetCatalogItem {
  const mapping = definition.mappings.find(c => c.ids?.includes(id) || matchesAny(id, c.match ?? []))
  const values = { ...definition.defaults, ...mapping }
  return {
    id,
    name: name ?? id.split(/[-_]+/).filter(Boolean).map(p => (p.length <= 3 ? p.toUpperCase() : `${p[0]!.toUpperCase()}${p.slice(1)}`)).join(' '),
    category: values.category,
    suggestedTarget: values.provisioning === 'optional' ? undefined : values.target,
    provisioning: values.provisioning,
    sortOrder: values.sortOrder,
    activeForUnmatchedPolicies: values.activeForUnmatchedPolicies,
    sources: [],
  }
}

function createCatalogSource(
  repositoryUrl: string, branch: string, sourceId: string, path: string,
  format: RuleSetFormat, behavior: RuleSetBehavior, nativeFor: RemoteRuleSetSourceOverrideTarget[], isDefault: boolean,
): RuleSetCatalogItemSource {
  const repo = parseGitHubRepository(repositoryUrl)
  return {
    sourceId,
    url: `https://raw.githubusercontent.com/${repo.owner}/${repo.name}/${encodeURIComponent(branch)}/${encodePath(path)}`,
    format, behavior, default: isDefault, nativeFor,
  }
}

async function fetchGitHubJson<T>(fetcher: typeof fetch, url: string): Promise<T> {
  const response = await safeRemoteFetch(
    fetcher, url,
    { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'UniConf' } },
    { timeoutMs: 15_000 },
  )
  if (!response.ok) throw new Error(`GitHub catalog scan returned HTTP ${response.status}`)
  return JSON.parse(await readResponseTextLimited(response, MAX_RESPONSE_BYTES, 'Rule catalog response is too large')) as T
}

function parseGitHubRepository(value: string): { owner: string; name: string } {
  try {
    const url = new URL(value)
    const [owner, name] = url.pathname.replace(/\.git\/?$/, '').split('/').filter(Boolean)
    const safeRe = /^[A-Za-z0-9._-]+$/
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || !owner || !name || !safeRe.test(owner) || !safeRe.test(name)) {
      throw new Error()
    }
    return { owner, name }
  } catch {
    throw new Error(`Unsupported GitHub repository URL: ${value}`)
  }
}

function matchesAny(value: string, patterns: string[]): boolean {
  return patterns.some((pattern) => {
    const re = pattern
      .replace(/[|\\{}()[\]^$+?.]/g, m => (m === '?' ? '[^/]' : `\\${m}`))
      .replace(/\*\*/g, '<<GLOBSTAR>>')
      .replace(/\*/g, '[^/]*')
      .replace(/<<GLOBSTAR>>/g, '.*')
    return new RegExp(`^${re}$`, 'i').test(value)
  })
}

const normalizeCatalogItemId = (value: string) =>
  value.replace(/!/g, 'not-').replace(/\+/g, '-plus').replace(/@/g, '-at-')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

const encodePath = (value: string) => value.split('/').map(encodeURIComponent).join('/')
