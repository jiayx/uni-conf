import { isPlainRecord } from '@uni-conf/shared'
import { jsonParse, newId } from '../db/helpers'
import type { RemoteRuleSet, RuleSetCatalogSnapshot, UnmatchedTrafficPolicy } from '@uni-conf/types'
import { getRuleSetCatalogSnapshot } from './rule-set-catalogs'
import { DEFAULT_WORKSPACE_ID } from './workspaces'

type TargetGroupInfo = { id: string; enabled: boolean }
type ExistingPreset = {
  id: string
  url: string
  format: RemoteRuleSet['format']
  behavior: RemoteRuleSet['behavior']
  target_group_id: string
  target_override_group_id?: string | null
  enabled: number
  sort_order: number
  notes: string
  source_overrides: RemoteRuleSet['sourceOverrides']
}

const SYSTEM_DISABLED_NOTE = '[uni-conf:auto-disabled:missing-target]'
const presetKey = (source: string, id: string) => `${source}:${id}`
const isSystemDisabled = (existing: { enabled: number; notes: string }) =>
  existing.enabled === 0 && existing.notes.includes(SYSTEM_DISABLED_NOTE)
const withSystemDisabledNote = (notes: string) =>
  notes.includes(SYSTEM_DISABLED_NOTE) ? notes : `${notes}\n${SYSTEM_DISABLED_NOTE}`

export async function ensureDefaultRemoteRuleSets(
  db: D1Database,
  ts: string,
  unmatchedTrafficPolicy: UnmatchedTrafficPolicy = 'proxy',
  snapshot?: RuleSetCatalogSnapshot,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<void> {
  const refreshCanonicalFields = snapshot !== undefined
  const catalogSnapshot = snapshot ?? await getRuleSetCatalogSnapshot()
  const [groups, existingPresets] = await Promise.all([
    listTargetGroups(db, workspaceId),
    listExistingPresetRows(db, workspaceId),
  ])
  const statements: D1PreparedStatement[] = []
  const managedPresetKeys = new Set(catalogSnapshot.catalogs.flatMap(catalog =>
    catalog.items.filter(item => item.provisioning !== 'optional').map(item => presetKey(catalog.id, item.id)),
  ))

  for (const [key, existing] of existingPresets) {
    if (!managedPresetKeys.has(key)) {
      statements.push(db.prepare(`DELETE FROM remote_rule_sets WHERE id = ? AND NOT EXISTS (
        SELECT 1 FROM export_configs e, json_each(e.include_remote_set_ids) ref
        WHERE e.workspace_id = remote_rule_sets.workspace_id AND ref.value = remote_rule_sets.id
      )`).bind(existing.id))
    }
  }

  for (const catalog of catalogSnapshot.catalogs) {
    for (const item of catalog.items) {
      if (item.provisioning === 'optional') continue
      const source = item.sources.find(c => c.default) ?? item.sources[0]
      if (!source || !item.suggestedTarget) continue

      const existing = existingPresets.get(presetKey(catalog.id, item.id))
      const targetGroup = groups.byName.get(item.suggestedTarget.toUpperCase())
      const notes = `${catalog.name}:${item.id}`
      if (!targetGroup) {
        if (existing && (existing.enabled !== 0 || (isSystemDisabled(existing) && existing.notes !== withSystemDisabledNote(notes)))) {
          statements.push(db.prepare('UPDATE remote_rule_sets SET enabled = 0, notes = ?, updated_at = ? WHERE id = ?')
            .bind(withSystemDisabledNote(notes), ts, existing.id))
        }
        continue
      }

      const overrideTarget = existing?.target_override_group_id ? groups.byId.get(existing.target_override_group_id) : undefined
      const activeForPolicy = item.activeForUnmatchedPolicies?.includes(unmatchedTrafficPolicy) !== false
      const targetEnabled = existing?.target_override_group_id ? overrideTarget?.enabled === true : targetGroup.enabled && activeForPolicy
      const state = resolveManagedPresetState(existing, targetEnabled, notes)
      const sortOrder = item.sortOrder ?? 900
      const catalogSourceOverrides = Object.fromEntries(item.sources
        .filter(s => !s.default)
        .flatMap(s => s.nativeFor.map(target => [target, s.url] as const)))

      if (existing) {
        const url = refreshCanonicalFields ? source.url : existing.url
        const format = refreshCanonicalFields ? source.format : existing.format
        const behavior = refreshCanonicalFields ? source.behavior : existing.behavior
        const sourceOverrides = refreshCanonicalFields
          ? mergeCatalogSourceOverrides(existing.source_overrides, catalogSourceOverrides, catalog.repositoryUrl)
          : existing.source_overrides
        if (
          existing.url === url && existing.format === format && existing.behavior === behavior
          && existing.target_group_id === targetGroup.id && existing.enabled === state.enabled
          && existing.sort_order === sortOrder && existing.notes === state.notes
          && JSON.stringify(existing.source_overrides) === JSON.stringify(sourceOverrides)
        ) continue
        statements.push(db.prepare(
          'UPDATE remote_rule_sets SET name = COALESCE(?, name), url = ?, format = ?, behavior = ?, source_overrides = ?, target_group_id = ?, enabled = ?, sort_order = ?, notes = ?, updated_at = ? WHERE id = ?',
        ).bind(refreshCanonicalFields ? item.name : null, url, format, behavior, JSON.stringify(sourceOverrides), targetGroup.id, state.enabled, sortOrder, state.notes, ts, existing.id))
        continue
      }

      statements.push(db.prepare(
        `INSERT INTO remote_rule_sets
          (id, name, url, format, behavior, preset_source, preset_id, source_overrides, target_group_id, update_interval, enabled, sort_order, last_updated, notes, created_at, updated_at, workspace_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 24, ?, ?, NULL, ?, ?, ?, ?)`,
      ).bind(
        newId(), item.name, source.url, source.format, source.behavior, catalog.id, item.id,
        JSON.stringify(catalogSourceOverrides), targetGroup.id, state.enabled, sortOrder, state.notes, ts, ts, workspaceId,
      ))
    }
  }

  if (statements.length > 0) await db.batch(statements)
}

async function listTargetGroups(db: D1Database, workspaceId: string) {
  const { results } = await db.prepare('SELECT id, name, enabled FROM groups WHERE workspace_id = ?')
    .bind(workspaceId)
    .all<{ id: string; name: string; enabled: number | boolean | null }>()
  const entries = results.map(g => ({ id: g.id, name: g.name, enabled: g.enabled !== 0 && g.enabled !== false }))
  return {
    byName: new Map<string, TargetGroupInfo>(entries.map(g => [g.name.toUpperCase(), { id: g.id, enabled: g.enabled }])),
    byId: new Map<string, TargetGroupInfo>(entries.map(g => [g.id, { id: g.id, enabled: g.enabled }])),
  }
}

async function listExistingPresetRows(db: D1Database, workspaceId: string): Promise<Map<string, ExistingPreset>> {
  const { results } = await db.prepare(
    'SELECT id, url, format, behavior, preset_source, preset_id, source_overrides, target_group_id, target_override_group_id, enabled, sort_order, notes FROM remote_rule_sets WHERE workspace_id = ? AND preset_source IS NOT NULL AND preset_id IS NOT NULL',
  ).bind(workspaceId)
    .all<Omit<ExistingPreset, 'source_overrides'> & { preset_source: string; preset_id: string; source_overrides: string | null }>()
  return new Map(results.map((row) => {
    const parsedOverrides = jsonParse<unknown>(row.source_overrides)
    return [
      presetKey(row.preset_source, row.preset_id),
      {
        id: row.id, url: row.url, format: row.format, behavior: row.behavior,
        target_group_id: row.target_group_id, target_override_group_id: row.target_override_group_id,
        enabled: row.enabled ?? 1, sort_order: row.sort_order ?? 0, notes: row.notes ?? '',
        source_overrides: isPlainRecord(parsedOverrides) ? parsedOverrides as RemoteRuleSet['sourceOverrides'] : {},
      },
    ]
  }))
}

function resolveManagedPresetState(
  existing: { enabled: number; notes: string } | undefined,
  targetEnabled: boolean,
  canonicalNotes: string,
): { enabled: number; notes: string } {
  if (!targetEnabled) {
    if (existing && existing.enabled === 0 && !isSystemDisabled(existing)) return { enabled: 0, notes: existing.notes }
    return { enabled: 0, notes: withSystemDisabledNote(canonicalNotes) }
  }
  return { enabled: existing && !isSystemDisabled(existing) ? existing.enabled : 1, notes: canonicalNotes }
}

function mergeCatalogSourceOverrides(
  existing: RemoteRuleSet['sourceOverrides'],
  canonical: RemoteRuleSet['sourceOverrides'],
  repositoryUrl: string,
): RemoteRuleSet['sourceOverrides'] {
  const repoPath = new URL(repositoryUrl).pathname.replace(/^\/|\.git$/g, '').toLowerCase()
  const merged = { ...canonical }
  for (const [target, url] of Object.entries(existing)) {
    if (!url) continue
    try {
      const parsed = new URL(url)
      if (!(parsed.hostname === 'raw.githubusercontent.com' && parsed.pathname.toLowerCase().startsWith(`/${repoPath}/`))) {
        merged[target as keyof typeof merged] = url
      }
    } catch {
      merged[target as keyof typeof merged] = url
    }
  }
  return merged
}
