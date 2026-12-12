import { Hono } from 'hono'
import type { Env } from '../types'
import { mapRule, newId, now } from '../db/helpers'
import type { ProxyRule } from '@uni-conf/types'
import {
  getRuleCompatibilityForPayload,
  isPlainRecord,
  MAX_RULE_BATCH_SELECTION,
  RULE_COMPATIBILITY,
  validateAndNormalizeRulePayload,
} from '@uni-conf/shared'
import { isEnabledTargetGroup, listEnabledTargetGroupIds, normalizeRuleTargetGroupId } from '../services/group-targets'
import { ensureZeroSetupDefaults } from '../services/zero-setup'
import {
  executeBatchEnabled,
  executeReorder,
  getNextSortOrder,
  normalizeNullableText,
  normalizeOptionalText,
  validateBatchEnabledInput,
  validateOptionalBooleanFields,
  validateReorderInput,
} from '../services/request-validation'
import { requestWorkspaceId } from '../services/workspaces'

const app = new Hono<{ Bindings: Env }>()

const RULE_INSERT_SQL = `INSERT INTO rules (id, name, type, payload, no_resolve, target_group_id, enabled, sort_order, notes, compatibility, created_at, updated_at, workspace_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

function prepareRuleInsert(
  db: D1Database,
  params: {
    id: string
    name: string | null
    type: ProxyRule['type']
    payload: string
    noResolve: boolean
    targetGroupId: string
    enabled: boolean
    sortOrder: number
    notes: string | null
    compatibility: ProxyRule['compatibility']
    ts: string
    workspaceId: string
  },
) {
  return db.prepare(RULE_INSERT_SQL).bind(
    params.id,
    params.name,
    params.type,
    params.payload,
    params.noResolve ? 1 : 0,
    params.targetGroupId,
    params.enabled ? 1 : 0,
    params.sortOrder,
    params.notes,
    JSON.stringify(params.compatibility),
    params.ts,
    params.ts,
    params.workspaceId,
  )
}

app.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM rules WHERE workspace_id = ? ORDER BY sort_order ASC, created_at ASC',
  ).bind(requestWorkspaceId(c)).all<Record<string, unknown>>()
  return c.json({ success: true, data: results.map(mapRule) })
})

app.post('/reorder', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const validation = validateRuleReorderInput(await c.req.json<unknown>())
  if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)

  const ok = await executeReorder(c.env.DB, 'rules', workspaceId, validation.ids)
  if (!ok) {
    return c.json({ success: false, error: 'ids must be an exact permutation of all current rule ids' }, 409)
  }
  if (validation.ids.length === 0) return c.json({ success: true, data: [] })

  const { results } = await c.env.DB.prepare(
    'SELECT * FROM rules WHERE workspace_id = ? ORDER BY sort_order ASC, created_at ASC',
  ).bind(workspaceId).all<Record<string, unknown>>()
  return c.json({ success: true, data: results.map(mapRule) })
})

app.post('/batch', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const validation = validateRuleBatchCreateInput(await c.req.json<unknown>())
  if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)

  for (const [index, rule] of validation.rules.entries()) {
    const error = validateRuleInput(rule)
    if (error) return c.json({ success: false, error: `invalid rule at index ${index}: ${error}` }, 400)
  }

  const ts = now()
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  let nextOrder = await getNextSortOrder(c.env.DB, 'rules', workspaceId)
  const enabledTargetGroupIds = await listEnabledTargetGroupIds(c.env.DB, workspaceId)

  const statements: D1PreparedStatement[] = []
  const created: ProxyRule[] = []
  for (const rule of validation.rules) {
    const targetGroupId = normalizeRuleTargetGroupId(rule.targetGroupId, workspaceId)
    if (!enabledTargetGroupIds.has(targetGroupId)) {
      return c.json({ success: false, error: `target group is disabled or missing: ${targetGroupId}` }, 400)
    }
    const normalizedPayload = validateAndNormalizeRulePayload(rule.type!, rule.payload)
    if (!normalizedPayload.valid) return c.json({ success: false, error: normalizedPayload.message }, 400)
    const id = newId()
    const name = normalizeNullableRuleText(rule.name)
    const notes = normalizeNullableRuleText(rule.notes)
    const sortOrder = typeof rule.order === 'number' ? rule.order : nextOrder
    const compatibility = getRuleCompatibilityForPayload(rule.type!, normalizedPayload.payload)
    const enabled = rule.enabled !== false
    const noResolve = Boolean(rule.noResolve)
    nextOrder++

    statements.push(prepareRuleInsert(c.env.DB, {
      id, name, type: rule.type!, payload: normalizedPayload.payload, noResolve,
      targetGroupId, enabled, sortOrder, notes, compatibility, ts, workspaceId,
    }))
    created.push({
      id,
      ...(name ? { name } : {}),
      type: rule.type!,
      payload: normalizedPayload.payload,
      noResolve,
      targetGroupId,
      enabled,
      order: sortOrder,
      ...(notes ? { notes } : {}),
      compatibility,
      createdAt: ts,
      updatedAt: ts,
    })
  }

  await c.env.DB.batch(statements)
  return c.json({ success: true, data: created }, 201)
})

app.put('/batch-enabled', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const validation = validateRuleBatchEnabledInput(await c.req.json<unknown>())
  if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)

  const result = await executeBatchEnabled(c.env.DB, 'rules', workspaceId, validation.ids, validation.enabled)
  if (!result.ok) {
    return c.json({ success: false, error: `rules not found: ${result.missingIds.slice(0, 10).join(', ')}` }, 404)
  }
  await ensureZeroSetupDefaults(c.env.DB, result.ts, workspaceId)
  return c.json({
    success: true,
    data: { ids: validation.ids, enabled: validation.enabled, updatedCount: validation.ids.length },
  })
})

app.post('/', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const body = await c.req.json<Partial<ProxyRule>>()
  const error = validateRuleInput(body)
  if (error) return c.json({ success: false, error }, 400)
  const ruleType = body.type as ProxyRule['type']
  const targetGroupId = normalizeRuleTargetGroupId(body.targetGroupId, workspaceId)
  const normalizedPayload = validateAndNormalizeRulePayload(ruleType, body.payload)
  if (!normalizedPayload.valid) return c.json({ success: false, error: normalizedPayload.message }, 400)

  const ts = now()
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  if (!(await isEnabledTargetGroup(c.env.DB, targetGroupId, workspaceId))) {
    return c.json({ success: false, error: 'target group is disabled or missing' }, 400)
  }

  const id = newId()
  const sortOrder = body.order ?? await getNextSortOrder(c.env.DB, 'rules', workspaceId)
  await prepareRuleInsert(c.env.DB, {
    id,
    name: body.name ?? null,
    type: ruleType,
    payload: normalizedPayload.payload,
    noResolve: Boolean(body.noResolve),
    targetGroupId,
    enabled: body.enabled !== false,
    sortOrder,
    notes: body.notes ?? null,
    compatibility: getRuleCompatibilityForPayload(ruleType, normalizedPayload.payload),
    ts,
    workspaceId,
  }).run()

  const row = await c.env.DB.prepare('SELECT * FROM rules WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapRule(row!) }, 201)
})

app.get('/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM rules WHERE id = ? AND workspace_id = ?')
    .bind(c.req.param('id'), requestWorkspaceId(c))
    .first<Record<string, unknown>>()
  if (!row) return c.json({ success: false, error: 'Rule not found' }, 404)
  return c.json({ success: true, data: mapRule(row) })
})

app.put('/:id', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const id = c.req.param('id')
  const existing = await c.env.DB.prepare('SELECT * FROM rules WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  if (!existing) return c.json({ success: false, error: 'Rule not found' }, 404)

  const body = await c.req.json<Partial<ProxyRule>>()
  const booleanError = validateOptionalBooleanFields(body, ['noResolve', 'enabled'])
  if (booleanError) return c.json({ success: false, error: booleanError }, 400)
  const ts = now()
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const nextType = (body.type ?? existing.type) as ProxyRule['type']
  const nextPayload = (body.payload ?? existing.payload) as string
  if (!isValidRuleType(nextType)) return c.json({ success: false, error: 'invalid rule type' }, 400)
  const normalizedPayload = validateAndNormalizeRulePayload(nextType, nextPayload)
  if (!normalizedPayload.valid) return c.json({ success: false, error: normalizedPayload.message }, 400)
  if (body.targetGroupId !== undefined && !normalizeOptionalText(body.targetGroupId)) {
    return c.json({ success: false, error: 'targetGroupId is required' }, 400)
  }
  if (body.targetGroupId !== undefined && !(await isEnabledTargetGroup(c.env.DB, body.targetGroupId, workspaceId))) {
    return c.json({ success: false, error: 'target group is disabled or missing' }, 400)
  }

  await c.env.DB.prepare(
    `UPDATE rules SET
      name = ?, type = ?, payload = ?, no_resolve = ?,
      target_group_id = ?, enabled = ?, sort_order = ?,
      notes = ?, compatibility = ?, updated_at = ?
     WHERE id = ? AND workspace_id = ?`,
  ).bind(
    body.name !== undefined ? normalizeNullableRuleText(body.name) : existing.name,
    body.type ?? existing.type,
    normalizedPayload.payload,
    body.noResolve !== undefined ? (body.noResolve ? 1 : 0) : existing.no_resolve,
    body.targetGroupId ?? existing.target_group_id,
    body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled,
    body.order !== undefined ? body.order : existing.sort_order,
    body.notes !== undefined ? normalizeNullableRuleText(body.notes) : existing.notes,
    JSON.stringify(getRuleCompatibilityForPayload(nextType, normalizedPayload.payload)),
    ts,
    id,
    workspaceId,
  ).run()

  const updated = await c.env.DB.prepare('SELECT * FROM rules WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapRule(updated!) })
})

app.delete('/:id', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const id = c.req.param('id')
  const row = await c.env.DB.prepare('SELECT id FROM rules WHERE id = ? AND workspace_id = ?').bind(id, workspaceId).first()
  if (!row) return c.json({ success: false, error: 'Rule not found' }, 404)
  await c.env.DB.prepare('DELETE FROM rules WHERE id = ? AND workspace_id = ?').bind(id, workspaceId).run()
  await ensureZeroSetupDefaults(c.env.DB, now(), workspaceId)
  return c.json({ success: true, data: { id } })
})

export default app

const RULE_TYPES: ReadonlySet<ProxyRule['type']> = new Set(
  (Object.keys(RULE_COMPATIBILITY) as ProxyRule['type'][]).filter(type => type !== 'MATCH'),
)

export function isValidRuleType(value: unknown): value is ProxyRule['type'] {
  return RULE_TYPES.has(value as ProxyRule['type'])
}

export function validateRuleInput(rule: Partial<ProxyRule>): string | null {
  const booleanError = validateOptionalBooleanFields(rule, ['noResolve', 'enabled'])
  if (booleanError) return booleanError
  if (!isValidRuleType(rule.type)) return 'invalid rule type'
  const validation = validateAndNormalizeRulePayload(rule.type, rule.payload)
  return validation.valid ? null : validation.message
}

export const normalizeNullableRuleText = normalizeNullableText
export const validateRuleReorderInput = (value: unknown) => validateReorderInput(value, 'rule')
export const validateRuleBatchEnabledInput = (value: unknown) =>
  validateBatchEnabledInput(value, 'rule', MAX_RULE_BATCH_SELECTION)

type RuleBatchCreateValidation =
  | { valid: true; rules: Array<Partial<ProxyRule>> }
  | { valid: false; error: string }

export function validateRuleBatchCreateInput(value: unknown): RuleBatchCreateValidation {
  if (!isPlainRecord(value)) return { valid: false, error: 'body must be an object' }
  if (!Array.isArray(value.rules) || value.rules.length === 0 || value.rules.length > MAX_RULE_BATCH_SELECTION) {
    return { valid: false, error: `rules must contain between 1 and ${MAX_RULE_BATCH_SELECTION} items` }
  }
  for (const [index, rule] of value.rules.entries()) {
    if (!isPlainRecord(rule)) return { valid: false, error: `rule at index ${index} must be an object` }
  }
  return { valid: true, rules: value.rules as Array<Partial<ProxyRule>> }
}
