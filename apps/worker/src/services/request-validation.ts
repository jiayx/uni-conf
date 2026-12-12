import type { Context } from 'hono'
import type { CompatibilityWarningRemediation, ResourceDependency } from '@uni-conf/types'
import { isPlainRecord } from '@uni-conf/shared'
import { chunkValues, now } from '../db/helpers'
import { isSafeRemoteHttpUrl } from './safe-remote-fetch'

const BATCH_SQL_CHUNK_SIZE = 90

export function validateOptionalBooleanFields(
  value: object,
  fields: readonly string[],
): string | null {
  const body = value as Record<string, unknown>
  const invalidField = fields.find(
    field => body[field] !== undefined && typeof body[field] !== 'boolean',
  )
  return invalidField ? `${invalidField} must be a boolean` : null
}

export function normalizeOptionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text || undefined
}

export function normalizeNullableText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text || null
}

export function normalizeHttpUrl(value: unknown): string | undefined {
  const text = normalizeOptionalText(value)
  return text && isSafeRemoteHttpUrl(text) ? text : undefined
}

export function normalizeStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const items: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return null
    const text = item.trim()
    if (text) items.push(text)
  }
  return [...new Set(items)]
}

export type IdListValidation = { valid: true; value?: string[] } | { valid: false; error: string }

export function normalizeIdList(value: unknown, field: string): IdListValidation {
  if (value === undefined) return { valid: true }
  if (!Array.isArray(value)) return { valid: false, error: `${field} must be an array` }
  const ids: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      return { valid: false, error: `${field} must only contain non-empty strings` }
    }
    ids.push(item.trim())
  }
  return { valid: true, value: [...new Set(ids)] }
}

export function normalizePositiveInteger(value: unknown): number | undefined {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

export function normalizeNonNegativeInteger(value: unknown): number | undefined {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : undefined
}

export function normalizeInteger(value: unknown): number | undefined {
  const n = Number(value)
  return Number.isInteger(n) ? n : undefined
}

export function parseStoredIdList(value: string | null | undefined): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export type BatchEnabledValidation =
  | { valid: true; ids: string[]; enabled: boolean }
  | { valid: false; error: string }

export function validateBatchEnabledInput(
  value: unknown,
  itemLabel: string,
  maxItems: number,
): BatchEnabledValidation {
  if (!isPlainRecord(value)) return { valid: false, error: 'body must be an object' }
  if (typeof value.enabled !== 'boolean') return { valid: false, error: 'enabled must be a boolean' }
  if (!Array.isArray(value.ids) || value.ids.length === 0 || value.ids.length > maxItems) {
    return { valid: false, error: `ids must contain between 1 and ${maxItems} ${itemLabel} ids` }
  }
  const ids: string[] = []
  for (const item of value.ids) {
    if (typeof item !== 'string' || !item.trim()) {
      return { valid: false, error: `every ${itemLabel} id must be a non-empty string` }
    }
    ids.push(item.trim())
  }
  return { valid: true, ids: [...new Set(ids)], enabled: value.enabled }
}

export async function executeBatchEnabled(
  db: D1Database,
  table: 'nodes' | 'rules',
  workspaceId: string,
  ids: string[],
  enabled: boolean,
): Promise<{ ok: true; ts: string } | { ok: false; missingIds: string[] }> {
  const existingIds = new Set<string>()
  for (const chunk of chunkValues(ids, BATCH_SQL_CHUNK_SIZE)) {
    const placeholders = chunk.map(() => '?').join(', ')
    const { results } = await db.prepare(
      `SELECT id FROM ${table} WHERE workspace_id = ? AND id IN (${placeholders})`,
    ).bind(workspaceId, ...chunk).all<{ id: string }>()
    for (const row of results) existingIds.add(row.id)
  }
  const missingIds = ids.filter(id => !existingIds.has(id))
  if (missingIds.length > 0) return { ok: false, missingIds }

  const ts = now()
  const statements = chunkValues(ids, BATCH_SQL_CHUNK_SIZE).map(chunk => {
    const placeholders = chunk.map(() => '?').join(', ')
    return db.prepare(
      `UPDATE ${table} SET enabled = ?, updated_at = ? WHERE workspace_id = ? AND id IN (${placeholders})`,
    ).bind(enabled ? 1 : 0, ts, workspaceId, ...chunk)
  })
  await db.batch(statements)
  return { ok: true, ts }
}

export type ReorderValidation =
  | { valid: true; ids: string[] }
  | { valid: false; error: string }

export function validateReorderInput(value: unknown, itemLabel: string): ReorderValidation {
  if (!isPlainRecord(value)) return { valid: false, error: 'body must be an object' }
  if (!Array.isArray(value.ids)) return { valid: false, error: 'ids array is required' }
  const ids: string[] = []
  for (const item of value.ids) {
    if (typeof item !== 'string' || !item.trim()) {
      return { valid: false, error: `every ${itemLabel} id must be a non-empty string` }
    }
    ids.push(item.trim())
  }
  if (new Set(ids).size !== ids.length) {
    return { valid: false, error: `${itemLabel} ids must not contain duplicates` }
  }
  return { valid: true, ids }
}

export async function executeReorder(
  db: D1Database,
  table: 'rules' | 'groups',
  workspaceId: string,
  ids: string[],
  extraWhere = '',
): Promise<boolean> {
  const { results: currentRows } = await db.prepare(
    `SELECT id FROM ${table} WHERE workspace_id = ?`,
  ).bind(workspaceId).all<{ id: string }>()
  const currentIds = new Set(currentRows.map(row => row.id))
  if (ids.length !== currentRows.length || ids.some(id => !currentIds.has(id))) {
    return false
  }
  if (ids.length === 0) return true

  const ts = now()
  const whereClause = extraWhere ? ` AND ${extraWhere}` : ''
  await db.batch(
    ids.map((id, index) =>
      db.prepare(`UPDATE ${table} SET sort_order = ?, updated_at = ? WHERE id = ? AND workspace_id = ?${whereClause}`)
        .bind(index, ts, id, workspaceId),
    ),
  )
  return true
}

export interface ResourceDeleteBlocker {
  error: string
  dependency: ResourceDependency
  remediation: CompatibilityWarningRemediation
}

export function resourceInUseResponse(c: Context, blockers: ResourceDeleteBlocker[]): Response {
  return c.json({
    success: false,
    error: blockers[0]!.error,
    code: 'resource_in_use',
    details: {
      dependencies: blockers.map(blocker => ({
        ...blocker.dependency,
        remediation: blocker.remediation,
      })),
    },
  }, 409)
}

export async function getNextSortOrder(
  db: D1Database,
  table: 'rules' | 'groups' | 'remote_rule_sets',
  workspaceId: string,
): Promise<number> {
  const row = await db.prepare(`SELECT MAX(sort_order) AS max_order FROM ${table} WHERE workspace_id = ?`)
    .bind(workspaceId)
    .first<{ max_order: number | null }>()
  return (row?.max_order ?? -1) + 1
}
