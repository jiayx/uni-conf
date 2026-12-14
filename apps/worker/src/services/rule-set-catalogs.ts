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

const CATALOG_CACHE_KEY = 'rule-set-catalogs:v5'
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 15 * 60 * 1000
const MAX_RATE_LIMIT_COOLDOWN_MS = 60 * 60 * 1000
const KNOWN_EXT_RE = /\.(?:ya?ml|json|list|txt|srs|mrs)$/i

type CatalogRefreshEnv = Pick<Env, 'KV'> & Partial<Pick<Env, 'GITHUB_TOKEN'>>

interface CachedCatalogState {
  snapshot: RuleSetCatalogSnapshot
  etags: Record<string, string>
  branchShas: Record<string, string>
  rateLimitUntil?: number
}

interface GitTreeEntry {
  path?: string
  type?: string
}

interface GitTreeResponse {
  sha?: string
  tree?: GitTreeEntry[]
  truncated?: boolean
}

interface RepoBranchTarget {
  key: string
  repoKey: string
  owner: string
  name: string
  branch: string
}

interface TreeFetchResult {
  notModified: boolean
  etag?: string
  tree?: GitTreeResponse
}

class GitHubRateLimitError extends Error {
  readonly resetAtMs: number
  constructor(status: number, resetAtMs: number) {
    super(`GitHub catalog scan rate-limited (HTTP ${status})`)
    this.name = 'GitHubRateLimitError'
    this.resetAtMs = resetAtMs
  }
}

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

function isValidCatalogSnapshot(value: unknown): value is RuleSetCatalogSnapshot {
  if (!isPlainRecord(value) || value.schemaVersion !== 1 || typeof value.generatedAt !== 'string' || !Array.isArray(value.catalogs) || value.catalogs.length === 0) {
    return false
  }
  const ids = (value as unknown as RuleSetCatalogSnapshot).catalogs.map(c => c.id).sort()
  return ids.length === currentCatalogIds.length && ids.every((id, i) => id === currentCatalogIds[i])
}

function readStringMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  if (!isPlainRecord(value)) return result
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && v) result[k] = v
  }
  return result
}

async function readCachedCatalogState(kv?: KVNamespace): Promise<CachedCatalogState | null> {
  if (!kv || typeof kv.get !== 'function') return null
  try {
    const cached = await kv.get<unknown>(CATALOG_CACHE_KEY, 'json')
    if (!isPlainRecord(cached)) return null
    if (isValidCatalogSnapshot(cached.snapshot)) {
      return {
        snapshot: cached.snapshot,
        etags: readStringMap(cached.etags),
        branchShas: readStringMap(cached.branchShas),
        rateLimitUntil: typeof cached.rateLimitUntil === 'number' ? cached.rateLimitUntil : undefined,
      }
    }
    if (isValidCatalogSnapshot(cached)) {
      return { snapshot: cached, etags: {}, branchShas: {} }
    }
    return null
  } catch {
    return null
  }
}

export async function getRuleSetCatalogSnapshot(kv?: KVNamespace): Promise<RuleSetCatalogSnapshot> {
  const cached = await readCachedCatalogState(kv)
  return cached?.snapshot ?? bundledSnapshot
}

export async function refreshRuleSetCatalogSnapshot(
  env: CatalogRefreshEnv,
  fetcher: typeof fetch = fetch,
): Promise<RuleSetCatalogSnapshot> {
  const definitions = bundledRuleSetCatalogDefinitions.map(d => structuredClone(d)) as unknown as CatalogDefinition[]
  const previousState = await readCachedCatalogState(env.KV)
  const previousEtags = previousState?.etags ?? {}
  const previousBranchShas = previousState?.branchShas ?? {}
  const previousCatalogsById = new Map((previousState?.snapshot.catalogs ?? []).map(c => [c.id, c]))

  const targetsByKey = new Map<string, RepoBranchTarget>()
  const uniqueRepos = new Map<string, { owner: string; name: string }>()
  const definitionTargetKeys = new Map<string, string[]>()

  for (const definition of definitions) {
    const keys = new Set<string>()
    const addTarget = (repositoryUrl: string, branch: string) => {
      const target = createRepoBranchTarget(repositoryUrl, branch)
      targetsByKey.set(target.key, target)
      uniqueRepos.set(target.repoKey, { owner: target.owner, name: target.name })
      keys.add(target.key)
    }
    addTarget(definition.repositoryUrl, definition.branch)
    for (const source of definition.sources) {
      addTarget(source.repositoryUrl ?? definition.repositoryUrl, source.branch ?? definition.branch)
    }
    definitionTargetKeys.set(definition.id, [...keys])
  }

  // Zero-quota pre-check via Git Smart HTTP (info/refs) — does not consume api.github.com's 60 req/hr limit.
  const liveBranchShas = new Map<string, string>()
  for (const [repoKey, repo] of uniqueRepos) {
    const refs = await fetchGitBranchShas(fetcher, repo.owner, repo.name)
    for (const [branch, sha] of refs) liveBranchShas.set(`${repoKey}@${branch}`, sha)
  }

  const fetchResults = new Map<string, TreeFetchResult>()
  const nextEtags: Record<string, string> = {}
  const nextBranchShas: Record<string, string> = {}

  for (const target of targetsByKey.values()) {
    const liveSha = liveBranchShas.get(target.key)
    if (liveSha) nextBranchShas[target.key] = liveSha
    else if (previousBranchShas[target.key]) nextBranchShas[target.key] = previousBranchShas[target.key]!

    if (previousState && liveSha && previousBranchShas[target.key] === liveSha) {
      fetchResults.set(target.key, { notModified: true, etag: previousEtags[target.key] })
      if (previousEtags[target.key]) nextEtags[target.key] = previousEtags[target.key]!
      continue
    }

    const priorEtag = previousState ? previousEtags[target.key] : undefined
    const result = await fetchRepoTreeWithFallback(fetcher, target, env.GITHUB_TOKEN, priorEtag, liveSha)
    fetchResults.set(target.key, result)
    if (result.etag) nextEtags[target.key] = result.etag
  }

  const nowIso = new Date().toISOString()

  if (previousState && [...fetchResults.values()].every(result => result.notModified)) {
    const snapshot: RuleSetCatalogSnapshot = {
      schemaVersion: 1,
      generatedAt: nowIso,
      catalogs: previousState.snapshot.catalogs.map(catalog => ({ ...catalog, syncedAt: nowIso })),
    }
    await env.KV.put(CATALOG_CACHE_KEY, JSON.stringify({ snapshot, etags: nextEtags, branchShas: nextBranchShas }))
    return snapshot
  }

  const catalogs: RuleSetCatalog[] = []
  for (const definition of definitions) {
    const keys = definitionTargetKeys.get(definition.id) ?? []
    const cachedCatalog = previousCatalogsById.get(definition.id)
    if (cachedCatalog && keys.every(key => fetchResults.get(key)?.notModified)) {
      catalogs.push({ ...cachedCatalog, syncedAt: nowIso })
      continue
    }

    const trees = new Map<string, GitTreeResponse>()
    for (const key of keys) {
      const existing = fetchResults.get(key)
      if (existing?.tree) {
        trees.set(key, existing.tree)
        continue
      }
      const target = targetsByKey.get(key)!
      const fullResult = await fetchRepoTreeWithFallback(fetcher, target, env.GITHUB_TOKEN, undefined, liveBranchShas.get(key))
      fetchResults.set(key, fullResult)
      if (fullResult.etag) nextEtags[key] = fullResult.etag
      if (fullResult.tree) trees.set(key, fullResult.tree)
    }

    catalogs.push(scanCatalogFromTrees(definition, trees, nowIso, liveBranchShas))
  }

  const snapshot: RuleSetCatalogSnapshot = { schemaVersion: 1, generatedAt: nowIso, catalogs }
  await env.KV.put(CATALOG_CACHE_KEY, JSON.stringify({ snapshot, etags: nextEtags, branchShas: nextBranchShas }))
  return snapshot
}

export async function refreshRuleSetCatalogSnapshotIfDue(
  env: CatalogRefreshEnv,
  nowMs = Date.now(),
  fetcher: typeof fetch = fetch,
): Promise<RuleSetCatalogSnapshot | null> {
  const cached = await readCachedCatalogState(env.KV)
  if (cached?.rateLimitUntil && nowMs < cached.rateLimitUntil) return null
  if (cached) {
    const generatedAt = Date.parse(cached.snapshot.generatedAt)
    if (Number.isFinite(generatedAt) && nowMs - generatedAt < REFRESH_INTERVAL_MS) return null
  }
  try {
    return await refreshRuleSetCatalogSnapshot(env, fetcher)
  } catch (error) {
    if (error instanceof GitHubRateLimitError) {
      const cooldownUntil = Math.min(Math.max(error.resetAtMs, nowMs + DEFAULT_RATE_LIMIT_COOLDOWN_MS), nowMs + MAX_RATE_LIMIT_COOLDOWN_MS)
      await env.KV.put(CATALOG_CACHE_KEY, JSON.stringify({
        snapshot: cached?.snapshot ?? bundledSnapshot,
        etags: cached?.etags ?? {},
        branchShas: cached?.branchShas ?? {},
        rateLimitUntil: cooldownUntil,
      }))
      return null
    }
    throw error
  }
}

function scanCatalogFromTrees(
  definition: CatalogDefinition,
  trees: Map<string, GitTreeResponse>,
  syncedAt: string,
  liveBranchShas: Map<string, string>,
): RuleSetCatalog {
  const primaryTarget = createRepoBranchTarget(definition.repositoryUrl, definition.branch)
  const primaryTree = trees.get(primaryTarget.key)
  const items = new Map<string, RuleSetCatalogItem>()

  for (const source of definition.sources) {
    const srcRepoUrl = source.repositoryUrl ?? definition.repositoryUrl
    const srcBranch = source.branch ?? definition.branch
    const srcTarget = createRepoBranchTarget(srcRepoUrl, srcBranch)
    const srcTree = trees.get(srcTarget.key)
    const sourcePath = source.path.replace(/^\/+|\/+$/g, '')
    const prefix = `${sourcePath}/`

    const entries = (srcTree?.tree ?? []).filter(
      (entry): entry is { type: 'blob'; path: string } =>
        entry.type === 'blob'
        && typeof entry.path === 'string'
        && (entry.path === sourcePath || entry.path.startsWith(prefix)),
    )
    if (entries.length === 0) throw new Error(`${definition.id}:${source.path} does not contain files`)

    for (const entry of entries) {
      const basename = entry.path.split('/').at(-1) ?? ''
      if (!basename || !matchesAny(basename, source.include) || !KNOWN_EXT_RE.test(basename)) continue
      const filename = basename.replace(KNOWN_EXT_RE, '')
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
    id: definition.id,
    name: definition.name,
    repositoryUrl: definition.repositoryUrl,
    branch: definition.branch,
    commitSha: liveBranchShas.get(primaryTarget.key) ?? primaryTree?.sha,
    syncedAt,
    items: catalogItems,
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

async function fetchGitBranchShas(fetcher: typeof fetch, owner: string, name: string): Promise<Map<string, string>> {
  const refs = new Map<string, string>()
  try {
    const response = await safeRemoteFetch(
      fetcher,
      `https://github.com/${owner}/${name}.git/info/refs?service=git-upload-pack`,
      { headers: { 'User-Agent': 'UniConf' } },
      { timeoutMs: 8_000 },
    )
    if (!response.ok) return refs
    const body = await readResponseTextLimited(response, 256 * 1024, 'Git refs response is too large')
    for (const match of body.matchAll(/([0-9a-f]{40})\s+refs\/heads\/([^\s\0]+)/gi)) {
      refs.set(match[2]!, match[1]!)
    }
  } catch {
    // Non-fatal: fall through to GitHub REST API with ETag.
  }
  return refs
}

async function fetchRepoTreeWithFallback(
  fetcher: typeof fetch,
  target: RepoBranchTarget,
  githubToken?: string,
  ifNoneMatch?: string,
  liveSha?: string,
): Promise<TreeFetchResult> {
  const url = `https://api.github.com/repos/${target.owner}/${target.name}/git/trees/${encodeURIComponent(target.branch)}?recursive=1`
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'UniConf',
  }
  const token = githubToken?.trim()
  if (token) headers.Authorization = `Bearer ${token}`
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch

  const response = await safeRemoteFetch(fetcher, url, { headers }, { timeoutMs: 15_000 })
  const etag = response.headers.get('etag') ?? ifNoneMatch
  if (response.status === 304) return { notModified: true, etag }

  if (response.status === 403 || response.status === 429) {
    const fallbackTree = await fetchJsDelivrTree(fetcher, target, liveSha)
    if (fallbackTree) return { notModified: false, etag, tree: fallbackTree }
    const resetSeconds = Number(response.headers.get('x-ratelimit-reset'))
    const resetAtMs = Number.isFinite(resetSeconds) && resetSeconds > 0
      ? resetSeconds * 1000
      : Date.now() + DEFAULT_RATE_LIMIT_COOLDOWN_MS
    throw new GitHubRateLimitError(response.status, resetAtMs)
  }

  if (!response.ok) throw new Error(`GitHub catalog scan returned HTTP ${response.status}`)
  const tree = JSON.parse(await readResponseTextLimited(response, MAX_RESPONSE_BYTES, 'Rule catalog response is too large')) as GitTreeResponse
  return { notModified: false, etag, tree }
}

async function fetchJsDelivrTree(
  fetcher: typeof fetch,
  target: RepoBranchTarget,
  sha?: string,
): Promise<GitTreeResponse | null> {
  try {
    const url = `https://data.jsdelivr.com/v1/packages/gh/${target.owner}/${target.name}@${encodeURIComponent(target.branch)}?structure=flat`
    const response = await safeRemoteFetch(fetcher, url, { headers: { 'User-Agent': 'UniConf' } }, { timeoutMs: 12_000 })
    if (!response.ok) return null
    const parsed = JSON.parse(await readResponseTextLimited(response, MAX_RESPONSE_BYTES, 'jsDelivr catalog response is too large')) as {
      files?: Array<{ name?: string }>
    }
    if (!Array.isArray(parsed.files)) return null
    return {
      sha,
      tree: parsed.files
        .filter((file): file is { name: string } => typeof file.name === 'string')
        .map(file => ({ type: 'blob', path: file.name.replace(/^\/+/, '') })),
    }
  } catch {
    return null
  }
}

function createRepoBranchTarget(repositoryUrl: string, branch: string): RepoBranchTarget {
  const repo = parseGitHubRepository(repositoryUrl)
  const repoKey = `${repo.owner}/${repo.name}`
  return { key: `${repoKey}@${branch}`, repoKey, owner: repo.owner, name: repo.name, branch }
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
