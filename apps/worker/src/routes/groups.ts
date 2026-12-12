import { Hono } from 'hono'
import type { Env } from '../types'
import { mapGroup, newId, now } from '../db/helpers'
import type { ProxyGroup } from '@uni-conf/types'
import { listAutoCollectionKeysById, resolveRoutingGroupIds, withOutletRefs } from '../services/routing-policy-groups'
import { DEFAULT_HEALTH_CHECK, FOUNDATION_POLICY_GROUP_NAMES, isPlainRecord, ROUTING_POLICY_SCENARIOS } from '@uni-conf/shared'
import { ensureZeroSetupDefaults } from '../services/zero-setup'
import { validateGroupReferenceGraph } from '../services/group-reference-graph'
import {
  executeReorder,
  getNextSortOrder,
  normalizeIdList,
  normalizeOptionalText,
  parseStoredIdList,
  type ResourceDeleteBlocker,
  resourceInUseResponse,
  validateOptionalBooleanFields,
  validateReorderInput,
} from '../services/request-validation'
import { requestWorkspaceId } from '../services/workspaces'

const app = new Hono<{ Bindings: Env }>()
const GROUP_TYPES = new Set<ProxyGroup['type']>(['select', 'url-test', 'fallback', 'load-balance', 'direct', 'reject'])
const BUILTIN_ONLY_GROUP_TYPES = new Set<ProxyGroup['type']>(['direct', 'reject'])
const BUILTIN_POLICIES = new Set(['DIRECT', 'REJECT'])
const BUILTIN_GROUP_NAMES = new Set<string>([
  ...FOUNDATION_POLICY_GROUP_NAMES,
  ...ROUTING_POLICY_SCENARIOS.flatMap(scenario => scenario.groupNames),
].map(name => name.toUpperCase()))

app.get('/', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM groups WHERE workspace_id = ? ORDER BY sort_order ASC, created_at ASC',
  ).bind(workspaceId).all<Record<string, unknown>>()
  const autoCollectionKeysById = await listAutoCollectionKeysById(c.env.DB, workspaceId)
  return c.json({ success: true, data: withOutletRefs(results, autoCollectionKeysById).map(mapGroup) })
})

app.post('/reorder', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const validation = validateGroupReorderInput(await c.req.json<unknown>())
  if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)

  const ok = await executeReorder(c.env.DB, 'groups', workspaceId, validation.ids, 'is_builtin = 0')
  if (!ok) {
    return c.json({ success: false, error: 'ids must be an exact permutation of all current group ids' }, 409)
  }
  if (validation.ids.length === 0) return c.json({ success: true, data: [] })

  const { results } = await c.env.DB.prepare(
    'SELECT * FROM groups WHERE workspace_id = ? ORDER BY sort_order ASC',
  ).bind(workspaceId).all<Record<string, unknown>>()
  const autoCollectionKeysById = await listAutoCollectionKeysById(c.env.DB, workspaceId)
  return c.json({ success: true, data: withOutletRefs(results, autoCollectionKeysById).map(mapGroup) })
})

export const validateGroupReorderInput = (value: unknown) => validateReorderInput(value, 'group')

app.post('/', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const body = await c.req.json<Partial<ProxyGroup>>()
  const validation = validateGroupWrite(body, { create: true, isBuiltin: false })
  if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)

  const id = newId()
  const ts = now()
  const collectionError = await validateGroupCollectionReferences(c.env.DB, validation.collectionIds ?? [], workspaceId)
  if (collectionError) return c.json({ success: false, error: collectionError }, 409)
  const graphError = await validateGroupReferenceChange(c.env.DB, id, validation.groupIds ?? [], workspaceId)
  if (graphError) return c.json({ success: false, error: graphError }, 409)

  const sortOrder = await getNextSortOrder(c.env.DB, 'groups', workspaceId)
  await c.env.DB.prepare(
    `INSERT INTO groups (id, name, type, collection_ids, group_ids, builtins, test_url, interval, tolerance, lazy, enabled, sort_order, is_builtin, created_at, updated_at, workspace_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  ).bind(
    id, validation.name, validation.type,
    JSON.stringify(validation.collectionIds ?? []),
    JSON.stringify(validation.groupIds ?? []),
    JSON.stringify(validation.builtins ?? []),
    validation.testUrl ?? null, validation.interval, validation.tolerance,
    validation.lazy ? 1 : 0, validation.enabled ? 1 : 0, sortOrder, ts, ts, workspaceId,
  ).run()

  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const row = await c.env.DB.prepare('SELECT * FROM groups WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapGroup(row!) }, 201)
})

app.get('/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM groups WHERE id = ? AND workspace_id = ?')
    .bind(c.req.param('id'), requestWorkspaceId(c))
    .first<Record<string, unknown>>()
  if (!row) return c.json({ success: false, error: 'Group not found' }, 404)
  return c.json({ success: true, data: mapGroup(row) })
})

app.put('/:id', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const id = c.req.param('id')
  const existing = await c.env.DB.prepare('SELECT * FROM groups WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  if (!existing) return c.json({ success: false, error: 'Group not found' }, 404)
  if (existing.is_builtin) {
    return c.json({ success: false, error: 'Built-in groups are managed by routing templates' }, 403)
  }

  const body = await c.req.json<Partial<ProxyGroup>>()
  const ts = now()
  const validation = validateGroupWrite(body, { create: false, id, isBuiltin: false })
  if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)
  if (validation.groupIds !== undefined) {
    const graphError = await validateGroupReferenceChange(c.env.DB, id, validation.groupIds, workspaceId)
    if (graphError) return c.json({ success: false, error: graphError }, 409)
  }
  if (validation.collectionIds !== undefined) {
    const collectionError = await validateGroupCollectionReferences(c.env.DB, validation.collectionIds, workspaceId)
    if (collectionError) return c.json({ success: false, error: collectionError }, 409)
  }

  await c.env.DB.prepare(
    `UPDATE groups SET
      name = ?, type = ?, collection_ids = ?, group_ids = ?, builtins = ?,
      test_url = ?, interval = ?, tolerance = ?, lazy = ?, enabled = ?, updated_at = ?
     WHERE id = ? AND workspace_id = ?`,
  ).bind(
    validation.name ?? existing.name,
    validation.type ?? existing.type,
    validation.collectionIds !== undefined ? JSON.stringify(validation.collectionIds) : existing.collection_ids,
    validation.groupIds !== undefined ? JSON.stringify(validation.groupIds) : existing.group_ids,
    validation.builtins !== undefined ? JSON.stringify(validation.builtins) : existing.builtins,
    validation.testUrl !== undefined ? validation.testUrl : existing.test_url,
    validation.interval !== undefined ? validation.interval : existing.interval,
    validation.tolerance !== undefined ? validation.tolerance : existing.tolerance,
    validation.lazy !== undefined ? (validation.lazy ? 1 : 0) : existing.lazy,
    validation.enabled !== undefined ? (validation.enabled ? 1 : 0) : existing.enabled,
    ts, id, workspaceId,
  ).run()

  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const updated = await c.env.DB.prepare('SELECT * FROM groups WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapGroup(updated!) })
})

app.delete('/:id', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const id = c.req.param('id')
  const row = await c.env.DB.prepare('SELECT id, is_builtin FROM groups WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<{ id: string; is_builtin: number }>()
  if (!row) return c.json({ success: false, error: 'Group not found' }, 404)
  if (row.is_builtin) return c.json({ success: false, error: 'Cannot delete built-in group' }, 403)

  const deleteBlockers = await findGroupDeleteBlockers(c.env.DB, id, workspaceId)
  if (deleteBlockers.length > 0) return resourceInUseResponse(c, deleteBlockers)

  await c.env.DB.prepare('DELETE FROM groups WHERE id = ? AND workspace_id = ?').bind(id, workspaceId).run()
  await ensureZeroSetupDefaults(c.env.DB, now(), workspaceId)
  return c.json({ success: true, data: { id } })
})

export default app

async function validateGroupReferenceChange(
  db: D1Database,
  id: string,
  groupIds: readonly string[],
  workspaceId: string,
): Promise<string | undefined> {
  const { results } = await db.prepare('SELECT id, group_ids FROM groups WHERE workspace_id = ?')
    .bind(workspaceId)
    .all<{ id: string; group_ids: string | null }>()
  const nodes = results
    .filter(row => row.id !== id)
    .map(row => ({ id: row.id, groupIds: parseStoredIdList(row.group_ids) }))
  nodes.push({ id, groupIds: [...groupIds] })
  return validateGroupReferenceGraph(nodes)
}

async function validateGroupCollectionReferences(
  db: D1Database,
  collectionIds: readonly string[],
  workspaceId: string,
): Promise<string | undefined> {
  if (collectionIds.length === 0) return undefined
  const { results } = await db.prepare('SELECT id FROM collections WHERE workspace_id = ?')
    .bind(workspaceId)
    .all<{ id: string }>()
  const existingIds = new Set(results.map(row => row.id))
  const missingId = collectionIds.find(id => !existingIds.has(id))
  return missingId ? `group references a missing node group: ${missingId}` : undefined
}

export type GroupDeleteBlocker = ResourceDeleteBlocker

export async function findGroupDeleteBlockers(
  db: D1Database,
  id: string,
  workspaceId: string,
): Promise<GroupDeleteBlocker[]> {
  const [groups, rules, ruleSets, exportConfigs, settings] = await Promise.all([
    db.prepare('SELECT id, name, type, collection_ids, group_ids, enabled, is_builtin FROM groups WHERE workspace_id = ?')
      .bind(workspaceId)
      .all<{ id: string; name: string; type: string; collection_ids: string | null; group_ids: string | null; enabled: number; is_builtin: number }>(),
    db.prepare('SELECT id, name FROM rules WHERE target_group_id = ? AND workspace_id = ? ORDER BY sort_order, id')
      .bind(id, workspaceId)
      .all<{ id: string; name: string | null }>(),
    db.prepare('SELECT id, name FROM remote_rule_sets WHERE workspace_id = ? AND (target_group_id = ? OR target_override_group_id = ?) ORDER BY sort_order, id')
      .bind(workspaceId, id, id)
      .all<{ id: string; name: string }>(),
    db.prepare('SELECT id, name, include_group_ids FROM export_configs WHERE workspace_id = ?')
      .bind(workspaceId)
      .all<{ id: string; name: string; include_group_ids: string | null }>(),
    db.prepare('SELECT routing_outlet_preferences FROM app_settings WHERE id = ?')
      .bind(workspaceId)
      .first<{ routing_outlet_preferences: string | null }>(),
  ])

  const managedRoutingGroupIds = new Set(resolveRoutingGroupIds(groups.results))
  const blockers: GroupDeleteBlocker[] = [
    ...groups.results
      .filter(g => g.id !== id && !managedRoutingGroupIds.has(g.id) && parseStoredIdList(g.group_ids).includes(id))
      .map(parent => ({
        error: `group is referenced by policy group: ${parent.name || parent.id}`,
        dependency: { type: 'policy-group' as const, id: parent.id, name: parent.name || parent.id },
        remediation: { target: 'groups' as const, id: parent.id },
      })),
    ...rules.results.map(rule => ({
      error: `group is targeted by rule: ${rule.name || rule.id}`,
      dependency: { type: 'rule' as const, id: rule.id, name: rule.name || rule.id },
      remediation: { target: 'rules' as const, id: rule.id },
    })),
    ...ruleSets.results.map(ruleSet => ({
      error: `group is targeted by remote rule set: ${ruleSet.name || ruleSet.id}`,
      dependency: { type: 'remote-rule-set' as const, id: ruleSet.id, name: ruleSet.name || ruleSet.id },
      remediation: { target: 'remote-rule-sets' as const, id: ruleSet.id },
    })),
    ...exportConfigs.results
      .filter(config => parseStoredIdList(config.include_group_ids).includes(id))
      .map(config => ({
        error: `group is included by export profile: ${config.name || config.id}`,
        dependency: { type: 'export-profile' as const, id: config.id, name: config.name || config.id },
        remediation: { target: 'export' as const, id: config.id },
      })),
  ]

  if (settings?.routing_outlet_preferences) {
    try {
      const preferences = JSON.parse(settings.routing_outlet_preferences) as unknown
      if (isPlainRecord(preferences) && (Object.hasOwn(preferences, id) || Object.values(preferences).includes(`group:${id}`))) {
        blockers.push({
          error: 'group is selected by a routing outlet preference',
          dependency: { type: 'routing-outlet-preference', id },
          remediation: { target: 'groups' },
        })
      }
    } catch {
      // Corrupt settings must not make dependency inspection fail closed.
    }
  }
  return blockers
}

type GroupWriteValidation =
  | {
      valid: true
      name?: string
      type?: ProxyGroup['type']
      collectionIds?: string[]
      groupIds?: string[]
      builtins?: ProxyGroup['builtins']
      testUrl?: string | null
      interval?: number
      tolerance?: number
      lazy?: boolean
      enabled?: boolean
    }
  | { valid: false; error: string }

export function validateGroupWrite(
  body: Partial<ProxyGroup>,
  options: { create: boolean; id?: string; isBuiltin: boolean },
): GroupWriteValidation {
  const booleanError = validateOptionalBooleanFields(body, ['lazy', 'enabled'])
  if (booleanError) return { valid: false, error: booleanError }

  const name = normalizeOptionalText(body.name)
  if ((options.create || body.name !== undefined) && !name) return { valid: false, error: 'name is required' }
  if (!options.isBuiltin && name && BUILTIN_GROUP_NAMES.has(name.toUpperCase())) {
    return { valid: false, error: 'custom group name conflicts with a built-in policy group' }
  }

  const type = body.type
  if (options.create && !type) return { valid: false, error: 'type is required' }
  if (type !== undefined && !GROUP_TYPES.has(type)) return { valid: false, error: 'invalid group type' }
  if (!options.isBuiltin && type !== undefined && BUILTIN_ONLY_GROUP_TYPES.has(type)) {
    return { valid: false, error: 'DIRECT and REJECT are built-in foundation outlets' }
  }

  const collectionIds = normalizeIdList(body.collectionIds, 'collectionIds')
  if (!collectionIds.valid) return collectionIds
  const groupIds = normalizeIdList(body.groupIds, 'groupIds')
  if (!groupIds.valid) return groupIds
  if (options.id && groupIds.value?.includes(options.id)) {
    return { valid: false, error: 'groupIds cannot include the group itself' }
  }

  const builtins = normalizeBuiltins(body.builtins)
  if (!builtins.valid) return builtins
  const interval = normalizeNumber(body.interval, 'interval', false)
  if (!interval.valid) return interval
  const tolerance = normalizeNumber(body.tolerance, 'tolerance', true)
  if (!tolerance.valid) return tolerance

  return {
    valid: true,
    name,
    type,
    collectionIds: collectionIds.value,
    groupIds: groupIds.value,
    builtins: builtins.value,
    testUrl: body.testUrl !== undefined ? normalizeOptionalText(body.testUrl) ?? null : undefined,
    interval: options.create ? interval.value ?? DEFAULT_HEALTH_CHECK.interval : interval.value,
    tolerance: options.create ? tolerance.value ?? DEFAULT_HEALTH_CHECK.tolerance : tolerance.value,
    lazy: options.create ? body.lazy !== false : body.lazy,
    enabled: options.create ? body.enabled !== false : body.enabled,
  }
}

function normalizeBuiltins(value: unknown): { valid: true; value?: ProxyGroup['builtins'] } | { valid: false; error: string } {
  if (value === undefined) return { valid: true }
  if (!Array.isArray(value)) return { valid: false, error: 'builtins must be an array' }
  const builtins: ProxyGroup['builtins'] = []
  for (const item of value) {
    if (typeof item !== 'string' || !BUILTIN_POLICIES.has(item)) {
      return { valid: false, error: 'builtins must only contain DIRECT or REJECT' }
    }
    builtins.push(item as ProxyGroup['builtins'][number])
  }
  return { valid: true, value: [...new Set(builtins)] as ProxyGroup['builtins'] }
}

function normalizeNumber(
  value: unknown,
  field: string,
  allowZero: boolean,
): { valid: true; value?: number } | { valid: false; error: string } {
  if (value === undefined) return { valid: true }
  const n = Number(value)
  if (!Number.isFinite(n) || (allowZero ? n < 0 : n <= 0)) {
    return { valid: false, error: `${field} must be a ${allowZero ? 'non-negative' : 'positive'} number` }
  }
  return { valid: true, value: n }
}
