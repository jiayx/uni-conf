import {
  AUTO_NODE_TAG_GROUPS,
  type AutoNodeGroupMarker,
  countryCodeToFlag,
  DEFAULT_HEALTH_CHECK,
  DEFAULT_NODE_POOL_PREFIX,
  makeCountryAutoNodeGroupMarker,
  makeTagAutoNodeGroupMarker,
  parseAutoNodeGroupMarker,
} from '@uni-conf/shared'
import { newId } from '../db/helpers'
import { enabledNodeRowsQuery } from './enabled-node-rows'
import { getAppSettings } from './app-settings'
import { getNextSortOrder, parseStoredIdList } from './request-validation'
import type { AutoNodeGroupType } from '@uni-conf/types'
import { DEFAULT_WORKSPACE_ID, defaultNodePoolId } from './workspaces'

interface CountrySummary { countryCode: string; country: string; nodeCount?: number }
interface AutoNodeGroupPlan {
  key: string
  name: string
  type: AutoNodeGroupType
  filters: Array<Record<string, unknown>>
  markerText: string
}

const EXCLUDE_HIGH_MULTIPLIER_FILTER = {
  id: 'auto-exclude-high-multiplier',
  field: 'tag',
  operator: 'not_in',
  value: ['high-multiplier'],
  enabled: true,
} as const

const TYPE_SUFFIX: Record<AutoNodeGroupType, string> = { select: 'Select', fallback: 'Fallback', 'url-test': 'Auto' }

export async function syncAutoNodeGroups(db: D1Database, ts: string, workspaceId = DEFAULT_WORKSPACE_ID): Promise<void> {
  const settings = await getAppSettings(db, workspaceId)
  await ensureDefaultNodePoolCollection(db, ts, workspaceId)
  const enabledTypes = settings.autoNodeGroupsEnabled ? settings.autoNodeGroupTypes : []
  const autoCollections = await listAutoCollections(db, workspaceId)

  if (enabledTypes.length === 0) {
    for (const item of autoCollections) await deleteCollectionAndLinkedGroups(db, item.id, workspaceId)
    return
  }

  const [countries, tagKeys] = await Promise.all([
    listCountriesWithNodes(db, workspaceId),
    listTagGroupKeysWithNodes(db, workspaceId),
  ])
  const selectedKeys = settings.autoNodeGroupKeys !== undefined ? new Set(settings.autoNodeGroupKeys) : null
  const plans = buildAutoNodeGroupPlans(countries, tagKeys, enabledTypes, settings.autoNodeGroupIncludeFlag)
    .filter(plan => selectedKeys === null || selectedKeys.has(plan.key))
  const planKeys = new Set(plans.map(plan => plan.key))

  for (const item of autoCollections) {
    if (!planKeys.has(item.marker.key)) await deleteCollectionAndLinkedGroups(db, item.id, workspaceId)
  }

  const existingByKey = new Map(autoCollections.map(item => [item.marker.key, item]))
  for (const plan of plans) {
    const existing = existingByKey.get(plan.key)
    if (existing) {
      await updateAutoCollection(db, existing.id, plan.name, plan.filters, plan.markerText, ts)
      await ensureLinkedGroup(db, existing.id, plan.name, plan.type, ts, workspaceId)
    } else {
      const collectionId = newId()
      await db.prepare(
        `INSERT INTO collections
          (id, name, source_ids, node_ids, filters, renames, dedup, sort, sort_country_order, enabled, notes, created_at, updated_at, workspace_id)
         VALUES (?, ?, '[]', '[]', ?, '[]', 'full_config', 'name', '[]', 1, ?, ?, ?, ?)`,
      ).bind(collectionId, plan.name, JSON.stringify(plan.filters), plan.markerText, ts, ts, workspaceId).run()
      await createLinkedGroup(db, collectionId, plan.name, plan.type, ts, workspaceId)
    }
  }
}

async function ensureDefaultNodePoolCollection(db: D1Database, ts: string, workspaceId: string): Promise<void> {
  const filters = JSON.stringify([{ ...EXCLUDE_HIGH_MULTIPLIER_FILTER }])
  const collectionId = defaultNodePoolId(workspaceId)
  await db.prepare(
    `INSERT OR IGNORE INTO collections
      (id, workspace_id, name, source_ids, node_ids, filters, renames, dedup, sort, sort_country_order, enabled, notes, created_at, updated_at)
     VALUES (?, ?, '默认节点池', '[]', '[]', ?, '[]', 'full_config', 'name', '[]', 1, ?, ?, ?)`,
  ).bind(collectionId, workspaceId, filters, DEFAULT_NODE_POOL_PREFIX, ts, ts).run()
  await db.prepare(
    `UPDATE collections SET
     name = '默认节点池', source_ids = '[]', node_ids = '[]',
      filters = ?, renames = '[]', dedup = 'full_config', sort = 'name',
      sort_country_order = '[]', enabled = 1, notes = ?, updated_at = ?
     WHERE id = ? AND workspace_id = ?
       AND (name IS NOT '默认节点池' OR source_ids IS NOT '[]' OR node_ids IS NOT '[]'
         OR filters IS NOT ? OR renames IS NOT '[]' OR dedup IS NOT 'full_config'
         OR sort IS NOT 'name' OR sort_country_order IS NOT '[]' OR enabled IS NOT 1 OR notes IS NOT ?)`,
  ).bind(filters, DEFAULT_NODE_POOL_PREFIX, ts, collectionId, workspaceId, filters, DEFAULT_NODE_POOL_PREFIX).run()
}

async function listCountriesWithNodes(db: D1Database, workspaceId: string): Promise<CountrySummary[]> {
  const { results } = await db.prepare(
    `SELECT country_code, country, tags FROM (${enabledNodeRowsQuery(undefined, workspaceId)}) enabled_nodes
     WHERE country_code IS NOT NULL AND country_code != '' ORDER BY country_code ASC`,
  ).all<{ country_code: string; country: string | null; tags: string | null }>()

  const byCode = new Map<string, CountrySummary>()
  for (const row of results) {
    if (parseStoredIdList(row.tags).includes('high-multiplier')) continue
    const countryCode = row.country_code.trim().toUpperCase()
    const existing = byCode.get(countryCode)
    if (existing) {
      existing.nodeCount = (existing.nodeCount ?? 0) + 1
      if (!existing.country && row.country) existing.country = row.country
    } else {
      byCode.set(countryCode, { countryCode, country: row.country ?? row.country_code, nodeCount: 1 })
    }
  }
  return [...byCode.values()].sort((a, b) => (b.nodeCount ?? 0) - (a.nodeCount ?? 0) || a.countryCode.localeCompare(b.countryCode))
}

async function listTagGroupKeysWithNodes(db: D1Database, workspaceId: string): Promise<string[]> {
  const { results } = await db.prepare(`SELECT tags FROM (${enabledNodeRowsQuery(undefined, workspaceId)}) enabled_nodes`)
    .all<{ tags: string | null }>()
  const seenTags = new Set<string>()
  for (const row of results) {
    const tags = parseStoredIdList(row.tags)
    if (tags.includes('high-multiplier')) continue
    for (const tag of tags) seenTags.add(tag)
  }
  return AUTO_NODE_TAG_GROUPS.filter(g => g.tags.some(t => seenTags.has(t))).map(g => g.key)
}

export function buildAutoNodeGroupPlans(
  countries: CountrySummary[],
  tagKeys: string[],
  groupTypes: AutoNodeGroupType[] = ['url-test'],
  includeFlag = true,
): AutoNodeGroupPlan[] {
  const countryPlans = groupTypes.flatMap(type =>
    countries.map((country) => {
      const code = country.countryCode.trim().toUpperCase()
      const marker = makeCountryAutoNodeGroupMarker(country.countryCode, type)
      return {
        key: marker.key,
        name: [includeFlag ? countryCodeToFlag(code) : undefined, code, TYPE_SUFFIX[type]].filter(Boolean).join(' '),
        type,
        filters: [
          { id: `auto-country-${country.countryCode.toLowerCase()}`, field: 'countryCode', operator: 'equals', value: country.countryCode, enabled: true },
          { ...EXCLUDE_HIGH_MULTIPLIER_FILTER },
        ],
        markerText: marker.text,
      }
    }),
  )
  const tagKeySet = new Set(tagKeys)
  const tagPlans = groupTypes.flatMap(type =>
    AUTO_NODE_TAG_GROUPS.filter(g => tagKeySet.has(g.key)).map((group) => {
      const marker = makeTagAutoNodeGroupMarker(group.key, type)
      return {
        key: marker.key,
        name: type === 'url-test' ? group.name : `${group.name.replace(/\s+Auto$/, '')} ${TYPE_SUFFIX[type]}`,
        type,
        filters: [
          { id: `auto-tag-${group.key}`, field: 'tag', operator: 'in', value: [...group.tags], enabled: true },
          { ...EXCLUDE_HIGH_MULTIPLIER_FILTER },
        ],
        markerText: marker.text,
      }
    }),
  )
  return [...countryPlans, ...tagPlans]
}

async function listAutoCollections(db: D1Database, workspaceId: string): Promise<Array<{ id: string; marker: AutoNodeGroupMarker }>> {
  const { results } = await db
    .prepare("SELECT id, notes FROM collections WHERE workspace_id = ? AND notes IS NOT NULL AND notes != ''")
    .bind(workspaceId)
    .all<{ id: string; notes: string | null }>()
  return results
    .map(row => ({ id: row.id, marker: parseAutoNodeGroupMarker(row.notes) }))
    .filter((item): item is { id: string; marker: AutoNodeGroupMarker } => Boolean(item.marker))
}

async function updateAutoCollection(
  db: D1Database, id: string, name: string, filters: Array<Record<string, unknown>>, marker: string, ts: string,
): Promise<void> {
  const filtersJson = JSON.stringify(filters)
  await db.prepare(
    `UPDATE collections SET
     name = ?, source_ids = '[]', node_ids = '[]', filters = ?, renames = '[]',
      dedup = 'full_config', sort = 'name', sort_country_order = '[]', enabled = 1, notes = ?, updated_at = ?
     WHERE id = ?
       AND (name IS NOT ? OR source_ids IS NOT '[]' OR node_ids IS NOT '[]'
         OR filters IS NOT ? OR renames IS NOT '[]' OR dedup IS NOT 'full_config'
         OR sort IS NOT 'name' OR sort_country_order IS NOT '[]' OR enabled IS NOT 1 OR notes IS NOT ?)`,
  ).bind(name, filtersJson, marker, ts, id, name, filtersJson, marker).run()
}

async function createLinkedGroup(
  db: D1Database, collectionId: string, name: string, type: AutoNodeGroupType, ts: string, workspaceId: string,
): Promise<void> {
  const sortOrder = await getNextSortOrder(db, 'groups', workspaceId)
  await db.prepare(
    `INSERT INTO groups
      (id, name, type, collection_ids, group_ids, builtins, test_url, interval, tolerance, lazy, enabled, sort_order, is_builtin, created_at, updated_at, workspace_id)
     VALUES (?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?, 1, ?, 0, ?, ?, ?)`,
  ).bind(
    newId(), name, type, JSON.stringify([collectionId]),
    DEFAULT_HEALTH_CHECK.testUrl, DEFAULT_HEALTH_CHECK.interval, DEFAULT_HEALTH_CHECK.tolerance,
    DEFAULT_HEALTH_CHECK.lazy ? 1 : 0, sortOrder, ts, ts, workspaceId,
  ).run()
}

async function ensureLinkedGroup(
  db: D1Database, collectionId: string, name: string, type: AutoNodeGroupType, ts: string, workspaceId: string,
): Promise<void> {
  const collectionIds = JSON.stringify([collectionId])
  const row = await db.prepare(
    'SELECT id FROM groups WHERE workspace_id = ? AND is_builtin = 0 AND collection_ids = ? ORDER BY sort_order ASC LIMIT 1',
  ).bind(workspaceId, collectionIds).first<{ id: string }>()
  if (!row) { await createLinkedGroup(db, collectionId, name, type, ts, workspaceId); return }

  const fields = [name, type, collectionIds, DEFAULT_HEALTH_CHECK.testUrl, DEFAULT_HEALTH_CHECK.interval, DEFAULT_HEALTH_CHECK.tolerance, DEFAULT_HEALTH_CHECK.lazy ? 1 : 0]
  await db.prepare(
    `UPDATE groups SET
      name = ?, type = ?, collection_ids = ?, group_ids = '[]', builtins = '[]',
      test_url = ?, interval = ?, tolerance = ?, lazy = ?, enabled = 1, updated_at = ?
     WHERE id = ? AND workspace_id = ?
       AND (name IS NOT ? OR type IS NOT ? OR collection_ids IS NOT ?
         OR group_ids IS NOT '[]' OR builtins IS NOT '[]' OR test_url IS NOT ?
         OR interval IS NOT ? OR tolerance IS NOT ? OR lazy IS NOT ? OR enabled IS NOT 1)`,
  ).bind(...fields, ts, row.id, workspaceId, ...fields).run()
}

async function deleteCollectionAndLinkedGroups(db: D1Database, collectionId: string, workspaceId: string): Promise<void> {
  await db.prepare('DELETE FROM groups WHERE workspace_id = ? AND is_builtin = 0 AND collection_ids = ?')
    .bind(workspaceId, JSON.stringify([collectionId])).run()
  await db.prepare('DELETE FROM collections WHERE id = ? AND workspace_id = ?').bind(collectionId, workspaceId).run()
}
