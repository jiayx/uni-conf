import { Hono } from 'hono'
import type { Env } from '../types'
import { mapSource, newId, now } from '../db/helpers'
import {
  getSubscriptionUrlName,
  MAX_SOURCE_CONTENT_BYTES,
} from '@uni-conf/shared'
import type {
  SourceFormat,
  SourceImportPreview,
  SourceRefreshResult,
  SourceType,
} from '@uni-conf/types'
import { ensureZeroSetupDefaults } from '../services/zero-setup'
import {
  normalizeHttpUrl,
  normalizeNonNegativeInteger,
  normalizeNullableText,
  normalizeStringList,
  validateOptionalBooleanFields,
} from '../services/request-validation'
import { listSourceRemoteRuleSets } from '../services/source-rule-sets'
import { DEFAULT_WORKSPACE_ID, requestWorkspaceId } from '../services/workspaces'
import { filterUsableParsedContent, detectAndParse } from '../services/source-parser'
import {
  SourceRefreshError,
  refreshSourceById,
  importSourceFromContent,
  recordSourceRefreshError,
  type NodeDiffRow,
  createNodeDiffIndexes,
  classifyNodeImport,
  utf8ByteLength,
  isValidSourceFormat,
} from '../services/source-refresh'

const app = new Hono<{ Bindings: Env }>()

const SOURCE_INSERT_SQL = `INSERT INTO sources (id, name, type, url, format, enabled, node_count, last_updated, update_interval, user_agent, notes, tags, created_at, updated_at, workspace_id)
  VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?)`

function prepareSourceInsert(
  db: D1Database,
  params: {
    id: string
    name: string
    type: SourceType
    url: string | null
    format: SourceFormat
    enabled: boolean
    updateInterval: number
    userAgent: string | null
    notes: string | null
    tags: string[]
    ts: string
    workspaceId: string
  },
) {
  return db.prepare(SOURCE_INSERT_SQL).bind(
    params.id, params.name, params.type, params.url, params.format,
    params.enabled ? 1 : 0, params.updateInterval, params.userAgent,
    params.notes, JSON.stringify(params.tags), params.ts, params.ts, params.workspaceId,
  )
}

app.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, name, type, url, format, enabled, node_count, last_updated, last_refresh_error,
      update_interval, user_agent, notes, tags, source_groups,
      upload_bytes, download_bytes, total_bytes, expire_time, created_at, updated_at
     FROM sources WHERE workspace_id = ? AND type <> 'manual' ORDER BY created_at DESC`,
  ).bind(requestWorkspaceId(c)).all<Record<string, unknown>>()
  return c.json({ success: true, data: results.map(mapSource) })
})

app.post('/', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const body = await c.req.json<{
    name: string; type: string; url?: string; format?: string; enabled?: boolean
    updateInterval?: number; userAgent?: string; notes?: string; tags?: string[]; refreshAfterCreate?: boolean
  }>()

  const sourceType = body.type ?? (body.url ? 'url' : undefined)
  if (!sourceType) return c.json({ success: false, error: 'type is required' }, 400)
  if (!isValidSourceType(sourceType)) return c.json({ success: false, error: 'invalid source type' }, 400)
  if (sourceType !== 'url') return c.json({ success: false, error: 'subscription source creation only accepts URL sources' }, 400)
  const booleanError = validateOptionalBooleanFields(body, ['enabled', 'refreshAfterCreate'])
  if (booleanError) return c.json({ success: false, error: booleanError }, 400)
  const format = body.format ?? 'auto'
  if (!isValidSourceFormat(format)) return c.json({ success: false, error: 'invalid source format' }, 400)
  const normalizedUrl = normalizeHttpUrl(body.url)
  if (!body.url) return c.json({ success: false, error: 'url is required' }, 400)
  if (!normalizedUrl) return c.json({ success: false, error: 'url must be a public http(s) URL' }, 400)
  const sourceFields = validateSourceMutableFields(body)
  if (!sourceFields.valid) return c.json({ success: false, error: sourceFields.error }, 400)

  const id = newId()
  const ts = now()
  await prepareSourceInsert(c.env.DB, {
    id,
    name: resolveSourceNameInput(body.name, normalizedUrl),
    type: sourceType,
    url: normalizedUrl,
    format,
    enabled: body.enabled !== false,
    updateInterval: sourceFields.updateInterval ?? 0,
    userAgent: sourceFields.userAgent ?? null,
    notes: sourceFields.notes ?? null,
    tags: sourceFields.tags ?? [],
    ts,
    workspaceId,
  }).run()

  let refresh: SourceRefreshResult | undefined
  let refreshError: string | undefined
  if (body.refreshAfterCreate !== false) {
    try { refresh = await refreshSourceById(c.env.DB, id, workspaceId) }
    catch (err) { refreshError = err instanceof Error ? err.message : String(err) }
  }
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const row = await c.env.DB.prepare('SELECT * FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: { source: mapSource(row!), refresh, refreshError } }, 201)
})

function validateImportContentAndFormat(body: { content?: string; format?: string }):
  | { ok: true; content: string; format: SourceFormat }
  | { ok: false; status: 400 | 413; error: string } {
  const rawContent = typeof body.content === 'string' ? body.content : ''
  if (utf8ByteLength(rawContent) > MAX_SOURCE_CONTENT_BYTES) {
    return { ok: false, status: 413, error: 'source content exceeds the 4 MiB size limit' }
  }
  const content = rawContent.trim()
  if (!content) return { ok: false, status: 400, error: 'content is required' }
  const format = body.format ?? 'auto'
  if (!isValidSourceFormat(format)) return { ok: false, status: 400, error: 'invalid source format' }
  return { ok: true, content, format }
}

app.post('/import/preview', async (c) => {
  const contentCheck = validateImportContentAndFormat(await c.req.json<{ content?: string; format?: string }>())
  if (!contentCheck.ok) return c.json({ success: false, error: contentCheck.error }, contentCheck.status)

  const preview = previewParsedSourceContent(contentCheck.content, contentCheck.format)
  if (preview.nodeCount === 0) {
    return c.json({
      success: false,
      error: `No usable proxy nodes parsed from source content (detected format: ${preview.detectedFormat}, excluded: ${preview.excludedCount})`,
    }, 422)
  }
  return c.json({ success: true, data: preview })
})

app.post('/import', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const body = await c.req.json<{
    name?: string; content?: string; format?: string; notes?: string; tags?: string[]
    nodeImportMode?: 'all' | 'new-only'
  }>()

  const contentCheck = validateImportContentAndFormat(body)
  if (!contentCheck.ok) return c.json({ success: false, error: contentCheck.error }, contentCheck.status)
  const { content, format } = contentCheck

  if (body.nodeImportMode !== undefined && body.nodeImportMode !== 'all' && body.nodeImportMode !== 'new-only') {
    return c.json({ success: false, error: 'invalid node import mode' }, 400)
  }
  const sourceFields = validateSourceMutableFields(body)
  if (!sourceFields.valid) return c.json({ success: false, error: sourceFields.error }, 400)

  const nodeImportMode = body.nodeImportMode ?? 'all'
  if (nodeImportMode === 'new-only') {
    const newCount = await countNewNodesForImport(c.env.DB, content, format, workspaceId)
    if (newCount === 0) {
      return c.json({ success: false, error: 'No new nodes remain after applying the import mode' }, 409)
    }
  }

  const id = newId()
  const ts = now()
  const sourceName = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Imported Config'

  await prepareSourceInsert(c.env.DB, {
    id, name: sourceName, type: 'clipboard', url: null, format, enabled: true,
    updateInterval: sourceFields.updateInterval ?? 0, userAgent: sourceFields.userAgent ?? null,
    notes: sourceFields.notes ?? null, tags: sourceFields.tags ?? [], ts, workspaceId,
  }).run()

  let refresh: SourceRefreshResult | undefined
  let refreshError: string | undefined
  try {
    refresh = await importSourceFromContent(c.env.DB, id, content, format, { nodeImportMode }, workspaceId)
  } catch (err) {
    refreshError = err instanceof Error ? err.message : String(err)
    await recordSourceRefreshError(c.env.DB, id, refreshError)
  }
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)

  const row = await c.env.DB.prepare('SELECT * FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({
    success: true,
    data: { source: mapSource(row!), refresh, refreshError },
  }, 201)
})

app.get('/:id/rule-sets', async (c) => {
  const candidates = await listSourceRemoteRuleSets(c.env.DB, c.req.param('id'), requestWorkspaceId(c))
  if (candidates === null) return c.json({ success: false, error: 'Source not found' }, 404)
  return c.json({ success: true, data: candidates })
})

app.get('/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(c.req.param('id'), requestWorkspaceId(c))
    .first<Record<string, unknown>>()
  if (!row) return c.json({ success: false, error: 'Source not found' }, 404)
  return c.json({ success: true, data: mapSource(row) })
})

app.put('/:id', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const id = c.req.param('id')
  const existing = await c.env.DB.prepare('SELECT * FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  if (!existing) return c.json({ success: false, error: 'Source not found' }, 404)
  if (existing.type === 'manual') {
    return c.json({ success: false, error: 'The manual node source is managed internally' }, 403)
  }

  const body = await c.req.json<Record<string, unknown>>()
  if (body.type !== undefined) return c.json({ success: false, error: 'source type cannot be changed' }, 400)
  const booleanError = validateOptionalBooleanFields(body, ['enabled'])
  if (booleanError) return c.json({ success: false, error: booleanError }, 400)

  const ts = now()
  const nextType = String(existing.type)
  const nextUrl = body.url !== undefined ? normalizeHttpUrl(body.url) ?? String(body.url ?? '').trim() : String(existing.url ?? '')
  const nextFormat = body.format !== undefined ? String(body.format) : String(existing.format ?? 'auto')
  if (!isValidSourceType(nextType)) return c.json({ success: false, error: 'invalid source type' }, 400)
  if (!isValidSourceFormat(nextFormat)) return c.json({ success: false, error: 'invalid source format' }, 400)
  if (nextType === 'url' && !nextUrl) return c.json({ success: false, error: 'url is required' }, 400)
  if (nextType === 'url' && !isHttpUrl(nextUrl)) return c.json({ success: false, error: 'url must be a public http(s) URL' }, 400)
  const sourceFields = validateSourceMutableFields(body)
  if (!sourceFields.valid) return c.json({ success: false, error: sourceFields.error }, 400)

  await c.env.DB.prepare(
    `UPDATE sources SET
      refresh_revision = refresh_revision + 1, name = ?, type = ?, url = ?, format = ?, enabled = ?,
      update_interval = ?, user_agent = ?, notes = ?, tags = ?, updated_at = ?
     WHERE id = ? AND workspace_id = ?`,
  ).bind(
    'name' in body ? resolveSourceNameInput(body.name, nextUrl) : existing.name,
    nextType, nextUrl || null, nextFormat,
    body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled,
    sourceFields.updateInterval !== undefined ? sourceFields.updateInterval : existing.update_interval,
    'userAgent' in body ? sourceFields.userAgent ?? null : existing.user_agent,
    body.notes !== undefined ? sourceFields.notes : existing.notes,
    body.tags !== undefined ? JSON.stringify(sourceFields.tags) : existing.tags,
    ts, id, workspaceId,
  ).run()

  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const updated = await c.env.DB.prepare('SELECT * FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapSource(updated!) })
})

app.delete('/:id', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const id = c.req.param('id')
  const existing = await c.env.DB.prepare('SELECT type FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<{ type: SourceType }>()
  if (!existing) return c.json({ success: false, error: 'Source not found' }, 404)
  if (existing.type === 'manual') return c.json({ success: false, error: 'The manual node source is managed internally' }, 403)
  const deleted = await deleteSourceById(c.env.DB, id, now(), workspaceId)
  if (!deleted) return c.json({ success: false, error: 'Source could not be deleted' }, 409)
  return c.json({ success: true, data: { id } })
})

export async function deleteSourceById(
  db: D1Database,
  id: string,
  ts = now(),
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<boolean> {
  const existing = await db.prepare('SELECT id, type FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<{ id: string; type: SourceType }>()
  if (!existing || existing.type === 'manual') return false

  await db.batch([
    db.prepare('DELETE FROM nodes WHERE source_id = ?').bind(id),
    db.prepare('DELETE FROM sources WHERE id = ?').bind(id),
  ])
  await ensureZeroSetupDefaults(db, ts, workspaceId)
  return true
}

app.post('/:id/refresh', async (c) => {
  try {
    return c.json({ success: true, data: await refreshSourceById(c.env.DB, c.req.param('id'), requestWorkspaceId(c)) })
  } catch (err) {
    if (err instanceof SourceRefreshError) return c.json({ success: false, error: err.message }, err.status)
    return c.json({ success: false, error: err instanceof Error ? err.message : `Failed to fetch URL: ${String(err)}` }, 502)
  }
})

export function deriveSourceName(url: string | undefined): string {
  const value = url?.trim()
  if (!value) return '订阅源'
  try {
    const parsed = new URL(value)
    return getSubscriptionUrlName(value) || parsed.hostname.replace(/^www\./, '') || '订阅源'
  } catch {
    return value.length > 32 ? `${value.slice(0, 32)}...` : value
  }
}

export function resolveSourceNameInput(name: unknown, url: string | undefined): string {
  return typeof name === 'string' && name.trim() ? name.trim() : deriveSourceName(url)
}

const SOURCE_TYPES: ReadonlySet<SourceType> = new Set(['url', 'manual', 'file', 'clipboard'])
export const isValidSourceType = (value: unknown): value is SourceType => SOURCE_TYPES.has(value as SourceType)
export const isHttpUrl = (value: unknown): boolean => Boolean(normalizeHttpUrl(value))

type SourceMutableFieldsValidation =
  | { valid: true; updateInterval?: number; userAgent?: string | null; notes?: string | null; tags?: string[] }
  | { valid: false; error: string }

export function validateSourceMutableFields(body: {
  updateInterval?: unknown; userAgent?: unknown; notes?: unknown; tags?: unknown
}): SourceMutableFieldsValidation {
  const updateInterval = body.updateInterval !== undefined ? normalizeNonNegativeInteger(body.updateInterval) : undefined
  if (body.updateInterval !== undefined && updateInterval === undefined) {
    return { valid: false, error: 'updateInterval must be a non-negative integer' }
  }
  if (updateInterval !== undefined && updateInterval > 0 && updateInterval < 5) {
    return { valid: false, error: 'updateInterval must be 0 or at least 5 minutes' }
  }
  if (body.userAgent !== undefined && body.userAgent !== null && typeof body.userAgent !== 'string') {
    return { valid: false, error: 'userAgent must be a string or null' }
  }
  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== 'string') {
    return { valid: false, error: 'notes must be a string or null' }
  }
  const tags = body.tags !== undefined ? normalizeStringList(body.tags) : undefined
  if (tags === null) return { valid: false, error: 'tags must be an array of strings' }

  return {
    valid: true,
    updateInterval,
    userAgent: body.userAgent !== undefined ? normalizeNullableText(body.userAgent) : undefined,
    notes: body.notes !== undefined ? normalizeNullableText(body.notes) : undefined,
    tags,
  }
}

export function previewParsedSourceContent(rawContent: string, sourceFormat: SourceFormat = 'auto'): SourceImportPreview {
  const parsed = detectAndParse(rawContent, sourceFormat)
  const filtered = filterUsableParsedContent(parsed.nodes, parsed.groups)
  return {
    detectedFormat: parsed.format,
    nodeCount: filtered.nodes.length,
    excludedCount: filtered.excludedCount,
    ...(filtered.issues.length > 0 ? { issues: filtered.issues.slice(0, 100) } : {}),
    nodes: filtered.nodes.slice(0, 100).map(({ name, protocol, server, port, country, countryCode, tags }) => ({
      name, protocol, server, port, country, countryCode, tags,
    })),
  }
}

async function countNewNodesForImport(
  db: D1Database,
  rawContent: string,
  format: SourceFormat,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<number> {
  const parsed = detectAndParse(rawContent, format)
  const nodes = filterUsableParsedContent(parsed.nodes, parsed.groups).nodes
  if (nodes.length === 0) return 0

  const { results } = await db.prepare(
    'SELECT name, server, port, protocol, parsed_config FROM nodes WHERE workspace_id = ?',
  ).bind(workspaceId).all<NodeDiffRow>()
  const indexes = createNodeDiffIndexes(results)
  const seenIncoming = new Map<string, Set<string>>()
  return nodes.filter(node => classifyNodeImport(node, indexes, seenIncoming) === 'new').length
}

export default app
