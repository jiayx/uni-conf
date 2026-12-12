import { readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format, resolveConfig } from 'prettier'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const prettierOptions = (await resolveConfig(root)) ?? {}
const definitionPath = resolve(root, 'resources/rule-set-catalogs.json')
const definitionRoot = dirname(definitionPath)
const outputDirectory = resolve(root, 'apps/worker/src/generated/rule-set-catalogs')
const definitionIndex = JSON.parse(await readFile(definitionPath, 'utf8'))

if (definitionIndex.schemaVersion !== 1 || !Array.isArray(definitionIndex.catalogFiles)) {
  throw new Error('resources/rule-set-catalogs.json has an unsupported schema')
}
const definitions = await Promise.all(
  definitionIndex.catalogFiles.map(async (path) => {
    if (typeof path !== 'string' || !/^rule-set-catalogs\/[A-Za-z0-9._-]+\.json$/.test(path)) {
      throw new Error(`Unsupported catalog definition path: ${path}`)
    }
    return JSON.parse(await readFile(resolve(definitionRoot, path), 'utf8'))
  }),
)

const catalogs = []
for (const definition of definitions) catalogs.push(await scanCatalog(definition))
const bundledCatalogs = catalogs
  .map((catalog) => ({ ...catalog, items: catalog.items.filter((item) => item.provisioning !== 'optional') }))
  .filter((catalog) => catalog.items.length > 0)

const generatedAt = new Date().toISOString()
const formattedSnapshots = await Promise.all(
  bundledCatalogs.map((c) => format(JSON.stringify(compactRuleSetCatalog(c)), { ...prettierOptions, parser: 'json' })),
)
const definitionsSource = await format(
  `${definitionIndex.catalogFiles.map((p, i) => `import definition${i} from '../../../../../resources/${p}'`).join('\n')}

export const bundledRuleSetCatalogDefinitions = [${definitions.map((_, i) => `definition${i}`).join(', ')}] as const
`,
  { ...prettierOptions, parser: 'typescript' },
)
const indexSource = await format(
  `${bundledCatalogs.map((c, i) => `import catalog${i} from './${c.id}.snapshot.json'`).join('\n')}
import type {
  RemoteRuleSetSourceOverrideTarget, RuleSetBehavior, RuleSetCatalog,
  RuleSetCatalogSnapshot, RuleSetFormat, UnmatchedTrafficPolicy,
} from '@uni-conf/types'

type CompactRuleSetCatalog = {
  id: string; name: string
  repository: { url: string; branch: string; commit?: string }
  syncedAt: string
  sourceProfiles: Record<string, { urlTemplate: string; format: RuleSetFormat; behavior: RuleSetBehavior; nativeTargets: RemoteRuleSetSourceOverrideTarget[] }>
  defaultSourceSet: string
  sourceSets: Record<string, { defaultSource: string; sources: string[] }>
  routingGroups: Array<{
    sourceSet?: string
    routing: { category?: string; target?: string; provisioning?: 'foundation' | 'scenario' | 'optional'; order?: number; activeForUnmatchedPolicies?: UnmatchedTrafficPolicy[] }
    rules: Array<string | { id: string; name?: string; sourceSet?: string }>
  }>
}

export const bundledRuleSetCatalogSnapshot = {
  schemaVersion: 1,
  generatedAt: ${JSON.stringify(generatedAt)},
  catalogs: [${bundledCatalogs.map((_, i) => `expandRuleSetCatalog(catalog${i} as CompactRuleSetCatalog)`).join(', ')}],
} as RuleSetCatalogSnapshot

function expandRuleSetCatalog(catalog: CompactRuleSetCatalog): RuleSetCatalog {
  return {
    id: catalog.id,
    name: catalog.name,
    repositoryUrl: catalog.repository.url,
    branch: catalog.repository.branch,
    commitSha: catalog.repository.commit,
    syncedAt: catalog.syncedAt,
    items: catalog.routingGroups.flatMap(group =>
      group.rules.map(rule => {
        const ruleSet = typeof rule === 'string' ? { id: rule } : rule
        const sourceSet = catalog.sourceSets[ruleSet.sourceSet ?? group.sourceSet ?? catalog.defaultSourceSet]!
        return {
          id: ruleSet.id,
          name: ruleSet.name ?? ruleSet.id,
          category: group.routing.category,
          suggestedTarget: group.routing.target,
          provisioning: group.routing.provisioning,
          sortOrder: group.routing.order,
          activeForUnmatchedPolicies: group.routing.activeForUnmatchedPolicies,
          sources: sourceSet.sources.map(sourceId => {
            const { urlTemplate, nativeTargets, ...profile } = catalog.sourceProfiles[sourceId]!
            return {
              ...profile,
              sourceId,
              url: urlTemplate.replace('{id}', encodeURIComponent(ruleSet.id)),
              default: sourceId === sourceSet.defaultSource,
              nativeFor: nativeTargets,
            }
          }),
        }
      })),
  }
}
`,
  { ...prettierOptions, parser: 'typescript' },
)

await rm(outputDirectory, { recursive: true, force: true })
await mkdir(outputDirectory, { recursive: true })
await writeFile(resolve(outputDirectory, 'definitions.ts'), definitionsSource)
for (const [index, catalog] of bundledCatalogs.entries()) {
  await writeFile(resolve(outputDirectory, `${catalog.id}.snapshot.json`), formattedSnapshots[index])
}
await writeFile(resolve(outputDirectory, 'index.ts'), indexSource)
const countItems = (list) => list.reduce((sum, item) => sum + item.items.length, 0)
console.log(`Scanned ${catalogs.length} catalogs with ${countItems(catalogs)} rule sets; bundled ${bundledCatalogs.length} catalogs with ${countItems(bundledCatalogs)} managed rule sets`)

async function scanCatalog(definition) {
  const repository = parseRepository(definition.repositoryUrl)
  const branch = definition.branch || 'main'
  const itemMap = new Map()
  const commit = await githubJson(
    `https://api.github.com/repos/${repository.owner}/${repository.name}/branches/${encodeURIComponent(branch)}`,
  )

  for (const source of definition.sources) {
    const srcRepo = parseRepository(source.repositoryUrl ?? definition.repositoryUrl)
    const srcBranch = source.branch ?? branch
    const contents = await githubJson(
      `https://api.github.com/repos/${srcRepo.owner}/${srcRepo.name}/contents/${encodePath(source.path)}?ref=${encodeURIComponent(srcBranch)}`,
    )
    const entries = Array.isArray(contents) ? contents : contents?.type === 'file' ? [contents] : []
    if (entries.length === 0) throw new Error(`${definition.id}:${source.path} does not contain files`)
    for (const entry of entries) {
      if (entry.type !== 'file' || typeof entry.name !== 'string' || typeof entry.path !== 'string') continue
      if (!matchesAny(entry.name, source.include)) continue
      const filename = stripExtension(entry.name)
      const id = filename ? normalizeItemId(filename) : ''
      if (!id || definition.ignoredIds?.includes(id)) continue
      const item = itemMap.get(id) ?? createItem(definition, id, filename)
      item.sources.push(buildSource(source, source.repositoryUrl ?? definition.repositoryUrl, srcBranch, entry.path, source.default ?? source.id === definition.defaultSourceId))
      itemMap.set(id, item)
    }
  }

  for (const [id, override] of Object.entries(definition.overrides ?? {})) {
    if (definition.ignoredIds?.includes(id)) continue
    const existing = itemMap.get(id)
    if (!existing && !override.sources?.length) continue
    const item = existing ?? createItem(definition, id)
    if (override.name) item.name = override.name
    for (const source of override.sources ?? []) {
      const built = buildSource(source, source.repositoryUrl, source.branch, source.path, source.default !== false)
      if (built.default) for (const prev of item.sources) prev.default = false
      item.sources.push(built)
    }
    itemMap.set(id, item)
  }

  const items = [...itemMap.values()]
    .map((item) => {
      if (!item.sources.some((s) => s.default) && item.sources[0]) item.sources[0].default = true
      item.sources = item.sources.filter((s) => s.default || s.nativeFor.length > 0)
      return item
    })
    .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id))
  if (items.length === 0) throw new Error(`${definition.id} did not produce any rule sets`)

  return { id: definition.id, name: definition.name, repositoryUrl: definition.repositoryUrl, branch, commitSha: commit.commit?.sha, syncedAt: new Date().toISOString(), items }
}

function createItem(definition, id, name = humanize(id)) {
  const mapping = definition.mappings.find((c) => c.ids?.includes(id) || matchesAny(id, c.match))
  const v = { ...definition.defaults, ...mapping }
  return {
    id, name, category: v.category,
    suggestedTarget: v.provisioning === 'optional' ? undefined : v.target,
    provisioning: v.provisioning, sortOrder: v.sortOrder,
    activeForUnmatchedPolicies: v.activeForUnmatchedPolicies, sources: [],
  }
}

function buildSource(source, repositoryUrl, branch, path, isDefault) {
  return {
    sourceId: source.id,
    url: rawUrl(repositoryUrl, branch, path),
    format: source.format,
    behavior: source.behavior,
    default: isDefault,
    nativeFor: source.nativeFor ?? [],
  }
}

function compactRuleSetCatalog(catalog) {
  const sourceProfiles = {}
  const sourceSetByKey = new Map()
  const descriptors = catalog.items.map((item) => {
    for (const source of item.sources) {
      const profile = { urlTemplate: createUrlTemplate(source.url, item.id), format: source.format, behavior: source.behavior, nativeTargets: source.nativeFor }
      if (sourceProfiles[source.sourceId] && JSON.stringify(sourceProfiles[source.sourceId]) !== JSON.stringify(profile)) {
        throw new Error(`${catalog.id}:${source.sourceId} resolves to multiple source profiles`)
      }
      sourceProfiles[source.sourceId] = profile
    }
    const defaultSource = item.sources.find((s) => s.default)?.sourceId
    if (!defaultSource) throw new Error(`${catalog.id}:${item.id} does not have a default source`)
    const sourceSet = { defaultSource, sources: item.sources.map((s) => s.sourceId) }
    const sourceSetKey = JSON.stringify(sourceSet)
    const existing = sourceSetByKey.get(sourceSetKey)
    if (existing) existing.ruleIds.push(item.id)
    else sourceSetByKey.set(sourceSetKey, { value: sourceSet, ruleIds: [item.id] })
    return {
      id: item.id,
      ...(item.name === item.id ? {} : { name: item.name }),
      sourceSetKey,
      routing: { category: item.category, target: item.suggestedTarget, provisioning: item.provisioning, order: item.sortOrder, activeForUnmatchedPolicies: item.activeForUnmatchedPolicies },
    }
  })

  const sourceSetEntries = [...sourceSetByKey.entries()].sort((a, b) => b[1].ruleIds.length - a[1].ruleIds.length || a[0].localeCompare(b[0]))
  const defaultSourceSetKey = sourceSetEntries[0]?.[0]
  if (!defaultSourceSetKey) throw new Error(`${catalog.id} does not have a source set`)
  const defaultSources = sourceSetByKey.get(defaultSourceSetKey).value.sources
  const sourceSetIds = new Map([[defaultSourceSetKey, 'standard']])
  const usedIds = new Set(['standard'])
  for (const [key, entry] of sourceSetEntries) {
    if (key === defaultSourceSetKey) continue
    const missing = defaultSources.filter((id) => !entry.value.sources.includes(id))
    const added = entry.value.sources.filter((id) => !defaultSources.includes(id))
    const preferred = added.length === 0 && missing.length > 0 ? `without-${missing.join('-')}` : entry.ruleIds.length === 1 ? entry.ruleIds[0] : `sources-${sourceSetIds.size + 1}`
    sourceSetIds.set(key, uniqueIdentifier(preferred, usedIds))
  }
  const sourceSets = Object.fromEntries(
    [...sourceSetIds.entries()]
      .sort((a, b) => (a[1] === 'standard' ? -1 : b[1] === 'standard' ? 1 : a[1].localeCompare(b[1])))
      .map(([key, id]) => [id, sourceSetByKey.get(key).value]),
  )

  const routingGroupsByKey = new Map()
  for (const d of descriptors) {
    const key = JSON.stringify(d.routing)
    const group = routingGroupsByKey.get(key)
    if (group) group.descriptors.push(d)
    else routingGroupsByKey.set(key, { routing: d.routing, descriptors: [d] })
  }
  const routingGroups = [...routingGroupsByKey.values()].map((group) => {
    const groupSourceSet = sourceSetIds.get(mostFrequentValue(group.descriptors.map((d) => d.sourceSetKey)))
    const rules = group.descriptors.map((d) => {
      const sourceSet = sourceSetIds.get(d.sourceSetKey)
      const sourceSetOverride = sourceSet === groupSourceSet ? undefined : sourceSet
      return !d.name && !sourceSetOverride ? d.id : { id: d.id, ...(d.name ? { name: d.name } : {}), ...(sourceSetOverride ? { sourceSet: sourceSetOverride } : {}) }
    })
    return { ...(groupSourceSet === 'standard' ? {} : { sourceSet: groupSourceSet }), routing: group.routing, rules }
  })

  return {
    id: catalog.id, name: catalog.name,
    repository: { url: catalog.repositoryUrl, branch: catalog.branch, ...(catalog.commitSha ? { commit: catalog.commitSha } : {}) },
    syncedAt: catalog.syncedAt, sourceProfiles, defaultSourceSet: 'standard', sourceSets, routingGroups,
  }
}

function mostFrequentValue(values) {
  const counts = new Map()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0]
}

function uniqueIdentifier(preferredId, usedIds) {
  let candidate = preferredId
  for (let suffix = 2; usedIds.has(candidate); suffix += 1) candidate = `${preferredId}-${suffix}`
  usedIds.add(candidate)
  return candidate
}

function createUrlTemplate(url, itemId) {
  const idx = url.lastIndexOf('/')
  const filename = url.slice(idx + 1)
  const encodedId = encodeURIComponent(itemId)
  return filename.startsWith(`${encodedId}.`) ? `${url.slice(0, idx + 1)}{id}${filename.slice(encodedId.length)}` : url
}

async function githubJson(url) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'UniConf-catalog-generator',
      ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
  })
  if (!response.ok) throw new Error(`GitHub request failed (${response.status}): ${url}`)
  return response.json()
}

function parseRepository(value) {
  const url = new URL(value)
  const [owner, name] = url.pathname.replace(/\.git$/, '').split('/').filter(Boolean)
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || !owner || !name) {
    throw new Error(`Unsupported repository URL: ${value}`)
  }
  return { owner, name }
}

function rawUrl(repositoryUrl, branch, path) {
  const { owner, name } = parseRepository(repositoryUrl)
  return `https://raw.githubusercontent.com/${owner}/${name}/${encodeURIComponent(branch)}/${encodePath(path)}`
}

const encodePath = (value) => value.split('/').map(encodeURIComponent).join('/')
const globSource = (pattern) => pattern.replace(/\*\*|\*|\?|[|\\{}()[\]^$+.]/g, (m) => (m === '**' ? '.*' : m === '*' ? '[^/]*' : m === '?' ? '[^/]' : `\\${m}`))
const matchesAny = (value, patterns = []) => patterns.some((p) => new RegExp(`^${globSource(p)}$`, 'i').test(value))
const stripExtension = (value) => {
  const stripped = value.replace(/\.(?:ya?ml|json|list|txt|srs|mrs)$/i, '')
  return stripped === value ? null : stripped
}
const normalizeItemId = (value) =>
  value.replace(/!/g, 'not-').replace(/\+/g, '-plus').replace(/@/g, '-at-').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
const humanize = (value) =>
  value.split(/[-_]+/).filter(Boolean).map((p) => (p.length <= 3 ? p.toUpperCase() : `${p[0].toUpperCase()}${p.slice(1)}`)).join(' ')
