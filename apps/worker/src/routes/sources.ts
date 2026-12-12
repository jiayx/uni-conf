import { Hono, type Context } from 'hono'
import { load as parseYAML } from 'js-yaml'
import type { Env } from '../types'
import { mapSource, newId, now } from '../db/helpers'
import {
  getSubscriptionUrlName,
  getRuleCompatibilityForPayload,
  isPlainRecord,
  MAX_SOURCE_CONTENT_BYTES,
} from '@uni-conf/shared'
import type {
  RuleType,
  SourceFormat,
  SourceImportConflictResolution,
  SourceImportDiffItem,
  SourceImportDiffSection,
  SourceImportPreview,
  SourceImportRun,
  SourceRefreshResult,
  SourceStructuredImportSummary,
  SourceType,
} from '@uni-conf/types'
import { ensureZeroSetupDefaults } from '../services/zero-setup'
import {
  getNextSortOrder,
  normalizeHttpUrl,
  normalizeNonNegativeInteger,
  normalizeNullableText,
  normalizeStringList,
  validateOptionalBooleanFields,
} from '../services/request-validation'
import { discoverSourceRemoteRuleSets, listSourceRemoteRuleSets } from '../services/source-rule-sets'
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
  nodeDiffExactKey,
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

app.post('/import', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const body = await c.req.json<{
    name?: string; content?: string; format?: string; notes?: string; tags?: string[]
    importStructured?: boolean; nodeImportMode?: 'all' | 'new-only'; structuredConflictResolutions?: unknown
  }>()

  const booleanError = validateOptionalBooleanFields(body, ['importStructured'])
  if (booleanError) return c.json({ success: false, error: booleanError }, 400)
  const contentCheck = validateImportContentAndFormat(body)
  if (!contentCheck.ok) return c.json({ success: false, error: contentCheck.error }, contentCheck.status)
  const { content, format } = contentCheck

  if (body.nodeImportMode !== undefined && body.nodeImportMode !== 'all' && body.nodeImportMode !== 'new-only') {
    return c.json({ success: false, error: 'invalid node import mode' }, 400)
  }
  const conflictResolutions = normalizeStructuredConflictResolutions(body.structuredConflictResolutions)
  if (!conflictResolutions.valid) return c.json({ success: false, error: conflictResolutions.error }, 400)
  const sourceFields = validateSourceMutableFields(body)
  if (!sourceFields.valid) return c.json({ success: false, error: sourceFields.error }, 400)

  if (body.nodeImportMode === 'new-only') {
    const nodeDiff = await buildNodeImportDiff(c.env.DB, content, format, workspaceId)
    if (nodeDiff.counts.new === 0) {
      return c.json({ success: false, error: 'No new nodes remain after applying the import mode' }, 409)
    }
  }
  let structuredOnlyPreview: SourceImportPreview | undefined
  const parsedPreview = previewParsedSourceContent(content, format)
  if (parsedPreview.nodeCount === 0 && body.importStructured) {
    await ensureZeroSetupDefaults(c.env.DB, now(), workspaceId)
    const reconciled = await reconcileStructuredImportPreview(c.env.DB, content, parsedPreview, workspaceId)
    if (hasImportableStructuredCandidates(reconciled)) structuredOnlyPreview = reconciled
  }

  const id = newId()
  const importRunId = newId()
  const ts = now()
  const sourceName = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Imported Config'
  const nodeImportMode = body.nodeImportMode ?? 'all'

  await c.env.DB.batch([
    prepareSourceInsert(c.env.DB, {
      id, name: sourceName, type: 'clipboard', url: null, format, enabled: true,
      updateInterval: sourceFields.updateInterval ?? 0, userAgent: sourceFields.userAgent ?? null,
      notes: sourceFields.notes ?? null, tags: sourceFields.tags ?? [], ts, workspaceId,
    }),
    c.env.DB.prepare(
      `INSERT INTO source_import_runs (id, source_id, source_name, format, node_import_mode, status, created_at, workspace_id)
       VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`,
    ).bind(importRunId, id, sourceName, format, nodeImportMode, ts, workspaceId),
  ])

  let refresh: SourceRefreshResult | undefined
  let refreshError: string | undefined
  if (structuredOnlyPreview) {
    refresh = await persistStructuredOnlySourceContent(c.env.DB, id, content, structuredOnlyPreview, ts)
  } else {
    try {
      refresh = await importSourceFromContent(c.env.DB, id, content, format, { nodeImportMode }, workspaceId)
    } catch (err) {
      refreshError = err instanceof Error ? err.message : String(err)
      await recordSourceRefreshError(c.env.DB, id, refreshError)
    }
  }
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)

  let structuredImport: StructuredImportSummary | undefined
  let structuredUndoChanges: StructuredImportUndoChange[] = []
  let structuredImportError: string | undefined
  if (body.importStructured) {
    try {
      const execution = await importStructuredSourceContent(c.env.DB, id, content, format, ts, conflictResolutions.value, workspaceId)
      structuredImport = execution.summary
      structuredUndoChanges = execution.undoChanges
    } catch (err) {
      structuredImportError = err instanceof Error ? err.message : String(err)
    }
  }
  const importRun = await completeSourceImportRun(c.env.DB, {
    id: importRunId, sourceId: id, sourceName, format, nodeImportMode,
    refresh, refreshError, structuredImport, structuredUndoChanges, structuredImportError,
    createdAt: ts, completedAt: now(),
  })

  const row = await c.env.DB.prepare('SELECT * FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({
    success: true,
    data: { source: mapSource(row!), refresh, refreshError, structuredImport, structuredImportError, importRun },
  }, 201)
})

app.post('/import/preview', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const contentCheck = validateImportContentAndFormat(await c.req.json<{ content?: string; format?: string }>())
  if (!contentCheck.ok) return c.json({ success: false, error: contentCheck.error }, contentCheck.status)

  let preview = previewParsedSourceContent(contentCheck.content, contentCheck.format)
  await ensureZeroSetupDefaults(c.env.DB, now(), workspaceId)
  preview = await reconcileStructuredImportPreview(c.env.DB, contentCheck.content, preview, workspaceId)
  if (preview.nodeCount === 0 && !hasImportableStructuredCandidates(preview)) {
    return c.json({
      success: false,
      error: `No usable proxy nodes parsed from source content (detected format: ${preview.detectedFormat}, excluded: ${preview.excludedCount})`,
    }, 422)
  }
  return c.json({ success: true, data: preview })
})

app.get('/imports', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  await recoverStaleSourceImportRuns(c.env.DB, now(), workspaceId)
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM source_import_runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50',
  ).bind(workspaceId).all<Record<string, unknown>>()
  return c.json({ success: true, data: results.map(mapSourceImportRun) })
})

async function loadRetryableImportRun(
  c: Context<{ Bindings: Env }>,
  kind: 'nodes' | 'structured',
): Promise<Response | {
  workspaceId: string
  runId: string
  run: Record<string, unknown>
  sourceId: string
  content: string
  format: SourceFormat
}> {
  const workspaceId = requestWorkspaceId(c)
  await recoverStaleSourceImportRuns(c.env.DB, now(), workspaceId)
  const runId = c.req.param('runId')!
  const run = await c.env.DB.prepare('SELECT * FROM source_import_runs WHERE id = ? AND workspace_id = ?')
    .bind(runId, workspaceId)
    .first<Record<string, unknown>>()
  if (!run) return c.json({ success: false, error: 'Import run not found' }, 404)

  const errorColumn = kind === 'nodes' ? 'refresh_error' : 'structured_error'
  if (run.status !== 'partial' || typeof run[errorColumn] !== 'string' || !run.source_id) {
    return c.json({ success: false, error: `${kind === 'nodes' ? 'Node' : 'Structured'} import is not retryable` }, 409)
  }
  const sourceId = String(run.source_id)
  const source = await c.env.DB.prepare('SELECT raw_content, format FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(sourceId, workspaceId)
    .first<{ raw_content: string | null; format: string }>()
  const content = source?.raw_content?.trim() ?? ''
  if (!source || !content) return c.json({ success: false, error: 'Imported source content is unavailable' }, 409)
  if (utf8ByteLength(content) > MAX_SOURCE_CONTENT_BYTES) {
    return c.json({ success: false, error: 'Stored source content exceeds the 4 MiB size limit' }, 422)
  }
  const format = isValidSourceFormat(source.format) ? source.format : 'auto'
  return { workspaceId, runId, run, sourceId, content, format }
}

app.post('/imports/:runId/nodes/preview', async (c) => {
  const loaded = await loadRetryableImportRun(c, 'nodes')
  if (loaded instanceof Response) return loaded
  let preview = previewParsedSourceContent(loaded.content, loaded.format)
  if (preview.nodeCount === 0) return c.json({ success: false, error: 'No usable proxy nodes are available to retry' }, 422)
  await ensureZeroSetupDefaults(c.env.DB, now(), loaded.workspaceId)
  preview = await reconcileStructuredImportPreview(c.env.DB, loaded.content, preview, loaded.workspaceId, loaded.sourceId)
  return c.json({ success: true, data: preview })
})

app.post('/imports/:runId/nodes/retry', async (c) => {
  const loaded = await loadRetryableImportRun(c, 'nodes')
  if (loaded instanceof Response) return loaded
  if (previewParsedSourceContent(loaded.content, loaded.format).nodeCount === 0) {
    return c.json({ success: false, error: 'No usable proxy nodes are available to retry' }, 422)
  }
  const claim = await c.env.DB.prepare(
    `UPDATE source_import_runs SET status = 'running', completed_at = ?
     WHERE id = ? AND status = 'partial' AND refresh_error = ?`,
  ).bind(now(), loaded.runId, loaded.run.refresh_error).run()
  if (Number(claim.meta?.changes ?? 0) === 0) {
    return c.json({ success: false, error: 'Node import retry is already running' }, 409)
  }

  try {
    const refresh = await importSourceFromContent(c.env.DB, loaded.sourceId, loaded.content, loaded.format, {
      nodeImportMode: loaded.run.node_import_mode === 'new-only' ? 'new-only' : 'all',
      allowEmptyNewOnly: true,
    }, loaded.workspaceId)
    const status = typeof loaded.run.structured_error === 'string' ? 'partial' : 'success'
    await c.env.DB.prepare(
      `UPDATE source_import_runs SET
        status = ?, node_count = ?, added_count = ?, updated_count = ?, skipped_existing_count = ?,
        refresh_error = NULL, completed_at = ?
       WHERE id = ? AND status = 'running'`,
    ).bind(status, refresh.nodeCount, refresh.addedCount, refresh.updatedCount ?? 0, refresh.skippedExistingCount ?? 0, now(), loaded.runId).run()
    const updated = await c.env.DB.prepare('SELECT * FROM source_import_runs WHERE id = ?')
      .bind(loaded.runId)
      .first<Record<string, unknown>>()
    return c.json({ success: true, data: { importRun: mapSourceImportRun(updated!), refresh } })
  } catch {
    await c.env.DB.prepare(
      `UPDATE source_import_runs SET status = 'partial', refresh_error = ?, completed_at = ?
       WHERE id = ? AND status = 'running'`,
    ).bind('Node import failed', now(), loaded.runId).run()
    return c.json({ success: false, error: 'Node import retry failed' }, 502)
  }
})

app.post('/imports/:runId/structured/preview', async (c) => {
  const loaded = await loadRetryableImportRun(c, 'structured')
  if (loaded instanceof Response) return loaded
  await ensureZeroSetupDefaults(c.env.DB, now(), loaded.workspaceId)
  const preview = await reconcileStructuredImportPreview(
    c.env.DB,
    loaded.content,
    previewParsedSourceContent(loaded.content, loaded.format),
    loaded.workspaceId,
  )
  return c.json({ success: true, data: preview })
})

app.post('/imports/:runId/structured/retry', async (c) => {
  const body = await c.req.json<{ structuredConflictResolutions?: unknown }>()
  const conflictResolutions = normalizeStructuredConflictResolutions(body.structuredConflictResolutions)
  if (!conflictResolutions.valid) return c.json({ success: false, error: conflictResolutions.error }, 400)

  const loaded = await loadRetryableImportRun(c, 'structured')
  if (loaded instanceof Response) return loaded
  const ts = now()
  const claim = await c.env.DB.prepare(
    `UPDATE source_import_runs SET status = 'running', completed_at = ?
     WHERE id = ? AND status = 'partial' AND structured_error = ?`,
  ).bind(ts, loaded.runId, loaded.run.structured_error).run()
  if (Number(claim.meta?.changes ?? 0) === 0) {
    return c.json({ success: false, error: 'Structured import retry is already running' }, 409)
  }

  try {
    await ensureZeroSetupDefaults(c.env.DB, ts, loaded.workspaceId)
    const execution = await importStructuredSourceContent(
      c.env.DB, loaded.sourceId, loaded.content, loaded.format, ts, conflictResolutions.value, loaded.workspaceId,
    )
    const priorChanges = parseStructuredUndoChanges(typeof loaded.run.structured_changes === 'string' ? loaded.run.structured_changes : null)
    const changes = [...priorChanges, ...execution.undoChanges]
    const conflictCount = execution.summary.conflictingRules + execution.summary.conflictingRemoteRuleSets + changes.length
    const status = typeof loaded.run.refresh_error === 'string' ? 'partial' : 'success'
    await c.env.DB.prepare(
      `UPDATE source_import_runs SET
        status = ?, rule_count = ?, remote_rule_set_count = ?, skipped_rule_count = ?, conflict_count = ?,
        structured_error = NULL, structured_changes = ?, completed_at = ?
       WHERE id = ? AND status = 'running'`,
    ).bind(
      status, execution.summary.rules, execution.summary.remoteRuleSets, execution.summary.skippedRules,
      conflictCount, JSON.stringify(changes), now(), loaded.runId,
    ).run()
    const updated = await c.env.DB.prepare('SELECT * FROM source_import_runs WHERE id = ?')
      .bind(loaded.runId)
      .first<Record<string, unknown>>()
    return c.json({ success: true, data: { importRun: mapSourceImportRun(updated!), structuredImport: execution.summary } })
  } catch {
    await c.env.DB.prepare(
      `UPDATE source_import_runs SET status = 'partial', structured_error = ?, completed_at = ?
       WHERE id = ? AND status = 'running'`,
    ).bind('Structured rule import failed', now(), loaded.runId).run()
    return c.json({ success: false, error: 'Structured rule import retry failed' }, 502)
  }
})

app.post('/imports/:runId/undo', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  await recoverStaleSourceImportRuns(c.env.DB, now(), workspaceId)
  const runId = c.req.param('runId')
  const run = await c.env.DB.prepare('SELECT * FROM source_import_runs WHERE id = ? AND workspace_id = ?')
    .bind(runId, workspaceId)
    .first<Record<string, unknown>>()
  if (!run) return c.json({ success: false, error: 'Import run not found' }, 404)
  if (run.status === 'undone' || !run.source_id) {
    return c.json({ success: false, error: 'Import run has already been undone' }, 409)
  }
  const deleted = await deleteSourceById(c.env.DB, String(run.source_id), now(), workspaceId)
  if (!deleted) return c.json({ success: false, error: 'Imported source no longer exists' }, 409)
  const updated = await c.env.DB.prepare('SELECT * FROM source_import_runs WHERE id = ?')
    .bind(runId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapSourceImportRun(updated!) })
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

  const marker = structuredImportMarker(id)
  const { results: importRunRows } = await db.prepare(
    `SELECT structured_changes FROM source_import_runs WHERE source_id = ? AND status != 'undone'`,
  ).bind(id).all<{ structured_changes: string | null }>()
  const restoreStatements = importRunRows
    .flatMap(row => parseStructuredUndoChanges(row.structured_changes))
    .map(change => change.kind === 'rule'
      ? db.prepare(
          `UPDATE rules SET target_group_id = ?, updated_at = ?
           WHERE id = ? AND target_group_id = ? AND EXISTS (SELECT 1 FROM groups WHERE id = ?)`,
        ).bind(change.beforeTargetId, ts, change.id, change.appliedTargetId, change.beforeTargetId)
      : db.prepare(
          `UPDATE remote_rule_sets SET target_group_id = ?, behavior = ?, update_interval = ?, updated_at = ?
           WHERE id = ? AND target_group_id = ? AND behavior = ? AND update_interval = ?
             AND preset_source IS NULL AND EXISTS (SELECT 1 FROM groups WHERE id = ?)`,
        ).bind(
          change.beforeTargetId, change.beforeBehavior, change.beforeUpdateInterval, ts, change.id,
          change.appliedTargetId, change.appliedBehavior, change.appliedUpdateInterval, change.beforeTargetId,
        ))
  await db.batch([
    ...restoreStatements,
    db.prepare('UPDATE remote_rule_sets SET source_id = NULL, source_missing = 1, updated_at = ? WHERE source_id = ?').bind(ts, id),
    db.prepare('DELETE FROM rules WHERE notes = ?').bind(marker),
    db.prepare('DELETE FROM remote_rule_sets WHERE notes = ?').bind(marker),
    db.prepare('DELETE FROM nodes WHERE source_id = ?').bind(id),
    db.prepare(
      `UPDATE source_import_runs SET status = 'undone', undone_at = ?, completed_at = COALESCE(completed_at, ?)
       WHERE source_id = ? AND status != 'undone'`,
    ).bind(ts, ts, id),
    db.prepare('DELETE FROM sources WHERE id = ?').bind(id),
  ])
  await ensureZeroSetupDefaults(db, ts, workspaceId)
  return true
}

interface CompleteSourceImportRunInput {
  id: string; sourceId: string; sourceName: string; format: SourceFormat
  nodeImportMode: 'all' | 'new-only'; refresh?: SourceRefreshResult; refreshError?: string
  structuredImport?: StructuredImportSummary; structuredUndoChanges: StructuredImportUndoChange[]
  structuredImportError?: string; createdAt: string; completedAt: string
}

async function completeSourceImportRun(db: D1Database, input: CompleteSourceImportRunInput): Promise<SourceImportRun> {
  const conflictCount = (input.structuredImport?.conflictingRules ?? 0)
    + (input.structuredImport?.conflictingRemoteRuleSets ?? 0)
    + input.structuredUndoChanges.length
  const status = input.refreshError || input.structuredImportError ? 'partial' : 'success'
  const refreshHistoryError = input.refreshError ? 'Node parsing or persistence failed' : null
  const structuredHistoryError = input.structuredImportError ? 'Structured rule import failed' : null
  const counts = {
    nodeCount: input.refresh?.nodeCount ?? 0,
    addedCount: input.refresh?.addedCount ?? 0,
    updatedCount: input.refresh?.updatedCount ?? 0,
    skippedExistingCount: input.refresh?.skippedExistingCount ?? 0,
    ruleCount: input.structuredImport?.rules ?? 0,
    remoteRuleSetCount: input.structuredImport?.remoteRuleSets ?? 0,
    skippedRuleCount: input.structuredImport?.skippedRules ?? 0,
  }
  await db.prepare(
    `UPDATE source_import_runs SET
      status = ?, node_count = ?, added_count = ?, updated_count = ?, skipped_existing_count = ?,
      rule_count = ?, remote_rule_set_count = ?, skipped_rule_count = ?, conflict_count = ?,
      refresh_error = ?, structured_error = ?, structured_changes = ?, completed_at = ?
     WHERE id = ?`,
  ).bind(
    status, counts.nodeCount, counts.addedCount, counts.updatedCount, counts.skippedExistingCount,
    counts.ruleCount, counts.remoteRuleSetCount, counts.skippedRuleCount, conflictCount,
    refreshHistoryError, structuredHistoryError, JSON.stringify(input.structuredUndoChanges), input.completedAt, input.id,
  ).run()
  return {
    id: input.id, sourceId: input.sourceId, sourceName: input.sourceName, format: input.format,
    nodeImportMode: input.nodeImportMode, status, ...counts, conflictCount,
    ...(refreshHistoryError ? { refreshError: refreshHistoryError } : {}),
    ...(structuredHistoryError ? { structuredError: structuredHistoryError } : {}),
    createdAt: input.createdAt, completedAt: input.completedAt, canUndo: true,
  }
}

function mapSourceImportRun(row: Record<string, unknown>): SourceImportRun {
  const sourceId = typeof row.source_id === 'string' ? row.source_id : undefined
  const status = String(row.status) as SourceImportRun['status']
  return {
    id: String(row.id),
    ...(sourceId ? { sourceId } : {}),
    sourceName: String(row.source_name),
    format: String(row.format) as SourceFormat,
    nodeImportMode: row.node_import_mode === 'new-only' ? 'new-only' : 'all',
    status,
    nodeCount: Number(row.node_count ?? 0),
    addedCount: Number(row.added_count ?? 0),
    updatedCount: Number(row.updated_count ?? 0),
    skippedExistingCount: Number(row.skipped_existing_count ?? 0),
    ruleCount: Number(row.rule_count ?? 0),
    remoteRuleSetCount: Number(row.remote_rule_set_count ?? 0),
    skippedRuleCount: Number(row.skipped_rule_count ?? 0),
    conflictCount: Number(row.conflict_count ?? 0),
    ...(typeof row.refresh_error === 'string' ? { refreshError: row.refresh_error } : {}),
    ...(typeof row.structured_error === 'string' ? { structuredError: row.structured_error } : {}),
    createdAt: String(row.created_at),
    ...(typeof row.completed_at === 'string' ? { completedAt: row.completed_at } : {}),
    ...(typeof row.undone_at === 'string' ? { undoneAt: row.undone_at } : {}),
    canUndo: Boolean(sourceId) && status !== 'undone',
  }
}

const STALE_SOURCE_IMPORT_RUN_MS = 10 * 60 * 1000

async function recoverStaleSourceImportRuns(db: D1Database, recoveredAt = now(), workspaceId = DEFAULT_WORKSPACE_ID): Promise<void> {
  const recoveredAtMs = Date.parse(recoveredAt)
  if (!Number.isFinite(recoveredAtMs)) return
  const staleBefore = new Date(recoveredAtMs - STALE_SOURCE_IMPORT_RUN_MS).toISOString()
  await db.prepare(
    `UPDATE source_import_runs SET
      status = 'partial',
      refresh_error = CASE WHEN structured_error IS NULL THEN COALESCE(refresh_error, 'Import did not complete') ELSE refresh_error END,
      completed_at = ?
     WHERE workspace_id = ? AND status = 'running' AND COALESCE(completed_at, created_at) < ?`,
  ).bind(recoveredAt, workspaceId, staleBefore).run()
}

app.post('/:id/refresh', async (c) => {
  try {
    return c.json({ success: true, data: await refreshSourceById(c.env.DB, c.req.param('id'), requestWorkspaceId(c)) })
  } catch (err) {
    if (err instanceof SourceRefreshError) return c.json({ success: false, error: err.message }, err.status)
    return c.json({ success: false, error: err instanceof Error ? err.message : `Failed to fetch URL: ${String(err)}` }, 502)
  }
})

async function persistStructuredOnlySourceContent(
  db: D1Database,
  id: string,
  rawContent: string,
  preview: SourceImportPreview,
  ts: string,
): Promise<SourceRefreshResult> {
  await db.prepare(
    `UPDATE sources SET raw_content = ?, node_count = 0, last_updated = ?, source_groups = '[]', last_refresh_error = NULL, updated_at = ? WHERE id = ?`,
  ).bind(rawContent, ts, ts, id).run()
  return {
    sourceId: id, success: true, nodeCount: 0, addedCount: 0, updatedCount: 0, removedCount: 0,
    excludedCount: preview.excludedCount, skippedExistingCount: 0, sourceGroupCount: 0, format: preview.detectedFormat,
  }
}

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
  const detectedFormat = resolveStructuredSourceFormat(rawContent, sourceFormat, parsed.format)
  const structured = parseStructuredSourceContent(rawContent, detectedFormat)
  const importedObjects: SourceImportPreview['importedObjects'] = [
    ...(filtered.nodes.length > 0 ? ['nodes' as const] : []),
    ...(filtered.groups.length > 0 ? ['source-groups' as const] : []),
    ...(structured.rules.length > 0 ? ['rules' as const] : []),
    ...(structured.remoteRuleSets.length > 0 ? ['remote-rule-sets' as const] : []),
  ]
  const preservedOnly: SourceImportPreview['preservedOnly'] = [
    ...(structured.skippedRules > 0 ? ['rules' as const] : []),
    ...(structured.hasDns ? ['dns' as const] : []),
    ...(structured.clientSettingKeys.length > 0 ? ['client-settings' as const] : []),
  ]
  return {
    detectedFormat,
    nodeCount: filtered.nodes.length,
    excludedCount: filtered.excludedCount,
    ...(filtered.issues.length > 0 ? { issues: filtered.issues.slice(0, 100) } : {}),
    sourceGroupCount: filtered.groups.length,
    groups: filtered.groups,
    nodes: filtered.nodes.slice(0, 100).map(({ name, protocol, server, port, country, countryCode, tags }) => ({
      name, protocol, server, port, country, countryCode, tags,
    })),
    importedObjects,
    preservedOnly,
    structured: {
      rules: structured.rules.length,
      remoteRuleSets: structured.remoteRuleSets.length,
      skippedRules: structured.skippedRules,
      duplicateRules: 0,
      duplicateRemoteRuleSets: 0,
      conflictingRules: 0,
      conflictingRemoteRuleSets: 0,
      unmappedTargets: [],
      hasDns: structured.hasDns,
      clientSettingKeys: structured.clientSettingKeys,
    },
    diff: {
      nodes: makeImportDiffSection(filtered.nodes.map((node, index) => ({
        key: `node:${index}:${node.protocol}:${node.server}:${node.port}:${node.name}`,
        label: node.name, status: 'new', changes: [],
      }))),
      rules: makeImportDiffSection(structured.rules.map((rule, index) => ({
        key: `rule:${index}:${structuredRuleBaseKey(rule.type, rule.payload, rule.noResolve)}`,
        label: structuredRuleLabel(rule), status: 'new', target: rule.target, changes: [],
      }))),
      remoteRuleSets: makeImportDiffSection(structured.remoteRuleSets.map((set, index) => ({
        key: `remote-rule-set:${index}:${set.url}`,
        label: set.name, status: 'new', target: set.target, changes: [],
      }))),
    },
  }
}

interface StructuredRuleImport { type: RuleType; payload: string; target: string; noResolve: boolean }
interface StructuredRuleSetImport { name: string; url: string; behavior: 'domain' | 'ipcidr' | 'classical'; updateInterval: number; target: string }
interface ParsedStructuredSource { rules: StructuredRuleImport[]; remoteRuleSets: StructuredRuleSetImport[]; skippedRules: number; hasDns: boolean; clientSettingKeys: string[] }
type StructuredImportSummary = Omit<SourceStructuredImportSummary, 'hasDns' | 'clientSettingKeys'>
type StructuredImportUndoChange =
  | { kind: 'rule'; id: string; beforeTargetId: string; appliedTargetId: string }
  | { kind: 'remote-rule-set'; id: string; beforeTargetId: string; beforeBehavior: string; beforeUpdateInterval: number; appliedTargetId: string; appliedBehavior: string; appliedUpdateInterval: number }

function parseStructuredUndoChanges(text: string | null): StructuredImportUndoChange[] {
  if (!text) return []
  try {
    const value = JSON.parse(text) as unknown
    if (!Array.isArray(value)) return []
    return value.filter((item): item is StructuredImportUndoChange => {
      if (!isPlainRecord(item) || typeof item.id !== 'string') return false
      if (item.kind === 'rule') return typeof item.beforeTargetId === 'string' && typeof item.appliedTargetId === 'string'
      return item.kind === 'remote-rule-set'
        && typeof item.beforeTargetId === 'string' && typeof item.beforeBehavior === 'string'
        && Number.isInteger(item.beforeUpdateInterval)
        && typeof item.appliedTargetId === 'string' && typeof item.appliedBehavior === 'string'
        && Number.isInteger(item.appliedUpdateInterval)
    })
  } catch {
    return []
  }
}

const STRUCTURED_RULE_TYPES = new Set<RuleType>([
  'DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-REGEX', 'IP-CIDR', 'IP-CIDR6',
  'IP-ASN', 'GEOIP', 'GEOSITE', 'PROCESS-NAME', 'PROCESS-PATH', 'PORT', 'SRC-PORT',
  'SRC-IP-CIDR', 'PROTOCOL', 'NETWORK', 'IN-TYPE', 'SCRIPT',
])
const CLIENT_SETTING_KEYS = [
  'port', 'socks-port', 'mixed-port', 'redir-port', 'tproxy-port', 'mode', 'ipv6',
  'allow-lan', 'bind-address', 'tun', 'profile', 'hosts',
] as const

function parseStructuredSourceContent(rawContent: string, format: SourceFormat): ParsedStructuredSource {
  const empty: ParsedStructuredSource = { rules: [], remoteRuleSets: [], skippedRules: 0, hasDns: false, clientSettingKeys: [] }
  if (format !== 'clash' && format !== 'mihomo') return empty

  let document: Record<string, unknown>
  try {
    const parsed = parseYAML(rawContent)
    if (!isPlainRecord(parsed)) return empty
    document = parsed
  } catch {
    return empty
  }

  const rules: StructuredRuleImport[] = []
  let skippedRules = 0
  for (const rawRule of Array.isArray(document.rules) ? document.rules : []) {
    if (typeof rawRule !== 'string') { skippedRules++; continue }
    const parts = rawRule.split(',').map(part => part.trim()).filter(Boolean)
    const rawType = parts[0]?.toUpperCase()
    if (!rawType) { skippedRules++; continue }
    if (rawType === 'RULE-SET') {
      if (!parts[1] || !parts[2]) skippedRules++
      continue
    }
    const normalizedType = rawType === 'DST-PORT' ? 'PORT' : rawType
    if (!STRUCTURED_RULE_TYPES.has(normalizedType as RuleType)) { skippedRules++; continue }
    const noResolve = parts.at(-1)?.toLowerCase() === 'no-resolve'
    const targetIndex = noResolve ? parts.length - 2 : parts.length - 1
    const target = parts[targetIndex]
    const payload = parts.slice(1, targetIndex).join(',')
    if (!target || !payload) { skippedRules++; continue }
    rules.push({ type: normalizedType as RuleType, payload, target, noResolve })
  }

  const remoteRuleSets: StructuredRuleSetImport[] = discoverSourceRemoteRuleSets(rawContent, format)
    .filter(c => Boolean(c.upstreamTarget))
    .map(c => ({
      name: c.name,
      url: c.url,
      behavior: c.behavior,
      updateInterval: c.updateInterval,
      target: c.upstreamTarget!,
    }))

  return {
    rules,
    remoteRuleSets,
    skippedRules,
    hasDns: isPlainRecord(document.dns),
    clientSettingKeys: CLIENT_SETTING_KEYS.filter(key => document[key] !== undefined),
  }
}

async function importStructuredSourceContent(
  db: D1Database,
  sourceId: string,
  rawContent: string,
  format: SourceFormat,
  ts: string,
  conflictResolutions: Record<string, SourceImportConflictResolution> = {},
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<{ summary: StructuredImportSummary; undoChanges: StructuredImportUndoChange[] }> {
  const detectedFormat = resolveStructuredSourceFormat(rawContent, format, detectAndParse(rawContent, format).format)
  const plan = await buildStructuredImportPlan(db, parseStructuredSourceContent(rawContent, detectedFormat), conflictResolutions, workspaceId)
  let [ruleOrder, setOrder] = await Promise.all([
    getNextSortOrder(db, 'rules', workspaceId),
    getNextSortOrder(db, 'remote_rule_sets', workspaceId),
  ])
  const marker = structuredImportMarker(sourceId)
  const statements: D1PreparedStatement[] = []
  const undoCandidates: Array<{ statementIndex: number; change: StructuredImportUndoChange }> = []

  for (const rule of plan.rules) {
    statements.push(db.prepare(
      `INSERT INTO rules (id, name, type, payload, no_resolve, target_group_id, enabled, sort_order, notes, compatibility, created_at, updated_at, workspace_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    ).bind(
      newId(), `Imported ${rule.type}`, rule.type, rule.payload, rule.noResolve ? 1 : 0, rule.targetId,
      ruleOrder++, marker, JSON.stringify(getRuleCompatibilityForPayload(rule.type, rule.payload)), ts, ts, workspaceId,
    ))
  }
  for (const set of plan.remoteRuleSets) {
    statements.push(db.prepare(
      `INSERT INTO remote_rule_sets
        (id, name, url, format, behavior, preset_source, preset_id, target_group_id, update_interval, enabled, sort_order, last_updated, notes, created_at, updated_at, workspace_id)
       VALUES (?, ?, ?, 'mihomo', ?, NULL, NULL, ?, ?, 1, ?, NULL, ?, ?, ?, ?)`,
    ).bind(newId(), set.name, set.url, set.behavior, set.targetId, set.updateInterval, setOrder++, marker, ts, ts, workspaceId))
  }
  for (const update of plan.ruleUpdates) {
    undoCandidates.push({ statementIndex: statements.length, change: { kind: 'rule', id: update.id, beforeTargetId: update.beforeTargetId, appliedTargetId: update.targetId } })
    statements.push(db.prepare('UPDATE rules SET target_group_id = ?, updated_at = ? WHERE id = ? AND target_group_id = ?')
      .bind(update.targetId, ts, update.id, update.beforeTargetId))
  }
  for (const update of plan.remoteRuleSetUpdates) {
    undoCandidates.push({
      statementIndex: statements.length,
      change: {
        kind: 'remote-rule-set', id: update.id,
        beforeTargetId: update.beforeTargetId, beforeBehavior: update.beforeBehavior, beforeUpdateInterval: update.beforeUpdateInterval,
        appliedTargetId: update.targetId, appliedBehavior: update.behavior, appliedUpdateInterval: update.updateInterval,
      },
    })
    statements.push(db.prepare(
      `UPDATE remote_rule_sets SET target_group_id = ?, behavior = ?, update_interval = ?, updated_at = ?
       WHERE id = ? AND target_group_id = ? AND behavior = ? AND update_interval = ? AND preset_source IS NULL`,
    ).bind(update.targetId, update.behavior, update.updateInterval, ts, update.id, update.beforeTargetId, update.beforeBehavior, update.beforeUpdateInterval))
  }

  const results = statements.length > 0 ? await db.batch(statements) : []
  const appliedChanges = undoCandidates.filter(({ statementIndex }) => Number(results[statementIndex]?.meta?.changes ?? 0) > 0)
  const appliedRuleUpdates = appliedChanges.filter(({ change }) => change.kind === 'rule').length
  const appliedRemoteRuleSetUpdates = appliedChanges.length - appliedRuleUpdates

  return {
    summary: {
      rules: plan.rules.length,
      remoteRuleSets: plan.remoteRuleSets.length,
      skippedRules: plan.skippedRules,
      duplicateRules: plan.duplicateRules,
      duplicateRemoteRuleSets: plan.duplicateRemoteRuleSets,
      conflictingRules: plan.conflictingRules + (plan.ruleUpdates.length - appliedRuleUpdates),
      conflictingRemoteRuleSets: plan.conflictingRemoteRuleSets + (plan.remoteRuleSetUpdates.length - appliedRemoteRuleSetUpdates),
      unmappedTargets: plan.unmappedTargets,
    },
    undoChanges: appliedChanges.map(({ change }) => change),
  }
}

function resolveStructuredSourceFormat(rawContent: string, requestedFormat: SourceFormat, detectedFormat: SourceFormat): SourceFormat {
  if (requestedFormat === 'clash' || requestedFormat === 'mihomo') return requestedFormat
  if (detectedFormat === 'clash' || detectedFormat === 'mihomo' || requestedFormat !== 'auto') return detectedFormat
  try {
    const document = parseYAML(rawContent)
    if (isPlainRecord(document) && (Array.isArray(document.rules) || isPlainRecord(document['rule-providers']))) return 'mihomo'
  } catch { /* Keep detected format */ }
  return detectedFormat
}

interface StructuredImportPlan {
  rules: Array<StructuredRuleImport & { targetId: string }>
  remoteRuleSets: Array<StructuredRuleSetImport & { targetId: string }>
  ruleUpdates: Array<{ id: string; beforeTargetId: string; targetId: string }>
  remoteRuleSetUpdates: Array<{
    id: string; beforeTargetId: string; beforeBehavior: string; beforeUpdateInterval: number
    targetId: string; behavior: string; updateInterval: number
  }>
  skippedRules: number; duplicateRules: number; duplicateRemoteRuleSets: number
  conflictingRules: number; conflictingRemoteRuleSets: number
  unmappedTargets: string[]; ruleDiff: SourceImportDiffItem[]; remoteRuleSetDiff: SourceImportDiffItem[]
}

function planStructuredEntries<TItem extends { target: string }, TExisting, TUpdate>(params: {
  items: TItem[]
  knownByKey: Map<string, TExisting[]>
  targetIds: Map<string, string>
  conflictResolutions: Record<string, SourceImportConflictResolution>
  unmappedTargets: Set<string>
  diffKey: (item: TItem, index: number) => string
  baseKey: (item: TItem) => string
  label: (item: TItem) => string
  isExact: (existing: TExisting, item: TItem, targetId: string) => boolean
  isResolvable: (existingList: TExisting[]) => boolean
  buildUpdate: (existing: TExisting, item: TItem, targetId: string) => TUpdate
  buildChanges: (existing: TExisting, item: TItem, targetId: string) => SourceImportDiffItem['changes']
  toSyntheticExisting: (item: TItem, targetId: string) => TExisting
}) {
  const created: Array<TItem & { targetId: string }> = []
  const updates: TUpdate[] = []
  const diff: SourceImportDiffItem[] = []
  let skipped = 0, duplicates = 0, conflicts = 0

  for (const [index, item] of params.items.entries()) {
    const key = params.diffKey(item, index)
    const label = params.label(item)
    const targetId = params.targetIds.get(item.target.trim().toLowerCase())
    if (!targetId) {
      skipped++
      params.unmappedTargets.add(item.target)
      diff.push({ key, label, status: 'unmapped', target: item.target, changes: [] })
      continue
    }
    const bKey = params.baseKey(item)
    const existingList = params.knownByKey.get(bKey) ?? []
    if (existingList.some(existing => params.isExact(existing, item, targetId))) {
      duplicates++
      diff.push({ key, label, status: 'duplicate', target: item.target, changes: [] })
      continue
    }
    if (existingList.length > 0) {
      const existing = existingList[0]!
      const resolvable = params.isResolvable(existingList)
      if (resolvable && params.conflictResolutions[key] === 'use-imported') {
        updates.push(params.buildUpdate(existing, item, targetId))
      } else {
        conflicts++
      }
      diff.push({ key, label, status: 'conflict', target: item.target, changes: params.buildChanges(existing, item, targetId), resolvable })
      continue
    }
    params.knownByKey.set(bKey, [params.toSyntheticExisting(item, targetId)])
    created.push({ ...item, targetId })
    diff.push({ key, label, status: 'new', target: item.target, changes: [] })
  }
  return { created, updates, diff, skipped, duplicates, conflicts }
}

async function buildStructuredImportPlan(
  db: D1Database,
  parsed: ParsedStructuredSource,
  conflictResolutions: Record<string, SourceImportConflictResolution> = {},
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<StructuredImportPlan> {
  if (parsed.rules.length === 0 && parsed.remoteRuleSets.length === 0) {
    return {
      rules: [], remoteRuleSets: [], ruleUpdates: [], remoteRuleSetUpdates: [],
      skippedRules: parsed.skippedRules, duplicateRules: 0, duplicateRemoteRuleSets: 0,
      conflictingRules: 0, conflictingRemoteRuleSets: 0, unmappedTargets: [], ruleDiff: [], remoteRuleSetDiff: [],
    }
  }

  const [groupResult, ruleResult, ruleSetResult] = await Promise.all([
    db.prepare('SELECT id, name FROM groups WHERE workspace_id = ? AND enabled = 1').bind(workspaceId).all<{ id: string; name: string }>(),
    db.prepare('SELECT id, type, payload, no_resolve, target_group_id FROM rules WHERE workspace_id = ?').bind(workspaceId)
      .all<{ id: string; type: string; payload: string; no_resolve: number; target_group_id: string }>(),
    db.prepare('SELECT id, name, url, behavior, update_interval, target_group_id, preset_source FROM remote_rule_sets WHERE workspace_id = ?').bind(workspaceId)
      .all<{ id: string; name: string; url: string; behavior: string; update_interval: number; target_group_id: string; preset_source: string | null }>(),
  ])

  const targetIds = new Map(groupResult.results.flatMap(row => [
    [row.name.trim().toLowerCase(), row.id] as const,
    [row.id.trim().toLowerCase(), row.id] as const,
  ]))
  const targetNamesById = new Map(groupResult.results.map(row => [row.id, row.name]))
  const knownRulesByBase = new Map<string, Array<{ id: string; targetId: string; targetName: string }>>()
  for (const row of ruleResult.results) {
    const key = structuredRuleBaseKey(row.type, row.payload, Boolean(row.no_resolve))
    const list = knownRulesByBase.get(key) ?? []
    list.push({ id: row.id, targetId: row.target_group_id, targetName: targetNamesById.get(row.target_group_id) ?? row.target_group_id })
    knownRulesByBase.set(key, list)
  }
  const knownRuleSetsByUrl = new Map<string, Array<{ id: string; targetId: string; targetName: string; behavior: string; updateInterval: number; managed: boolean }>>()
  for (const row of ruleSetResult.results) {
    const key = row.url.trim()
    const list = knownRuleSetsByUrl.get(key) ?? []
    list.push({
      id: row.id, targetId: row.target_group_id, targetName: targetNamesById.get(row.target_group_id) ?? row.target_group_id,
      behavior: row.behavior, updateInterval: Number(row.update_interval), managed: Boolean(row.preset_source),
    })
    knownRuleSetsByUrl.set(key, list)
  }

  const unmappedTargets = new Set<string>()
  const rulePlan = planStructuredEntries({
    items: parsed.rules,
    knownByKey: knownRulesByBase,
    targetIds,
    conflictResolutions,
    unmappedTargets,
    diffKey: (r, i) => `rule:${i}:${structuredRuleBaseKey(r.type, r.payload, r.noResolve)}`,
    baseKey: r => structuredRuleBaseKey(r.type, r.payload, r.noResolve),
    label: structuredRuleLabel,
    isExact: (e, _r, targetId) => e.targetId === targetId,
    isResolvable: list => list.length === 1 && Boolean(list[0]!.id),
    buildUpdate: (e, _r, targetId) => ({ id: e.id, beforeTargetId: e.targetId, targetId }),
    buildChanges: (e, r) => [{ field: 'target', before: e.targetName, after: r.target }],
    toSyntheticExisting: (r, targetId) => ({ id: '', targetId, targetName: targetNamesById.get(targetId) ?? r.target }),
  })
  const setPlan = planStructuredEntries({
    items: parsed.remoteRuleSets,
    knownByKey: knownRuleSetsByUrl,
    targetIds,
    conflictResolutions,
    unmappedTargets,
    diffKey: (s, i) => `remote-rule-set:${i}:${s.url}`,
    baseKey: s => s.url.trim(),
    label: s => s.name,
    isExact: (e, s, targetId) => e.targetId === targetId && e.behavior === s.behavior && e.updateInterval === s.updateInterval,
    isResolvable: list => list.length === 1 && Boolean(list[0]!.id) && !list[0]!.managed,
    buildUpdate: (e, s, targetId) => ({
      id: e.id, beforeTargetId: e.targetId, beforeBehavior: e.behavior, beforeUpdateInterval: e.updateInterval,
      targetId, behavior: s.behavior, updateInterval: s.updateInterval,
    }),
    buildChanges: (e, s, targetId) => [
      e.targetId !== targetId ? { field: 'target', before: e.targetName, after: s.target } : null,
      e.behavior !== s.behavior ? { field: 'behavior', before: e.behavior, after: s.behavior } : null,
      e.updateInterval !== s.updateInterval ? { field: 'updateInterval', before: String(e.updateInterval), after: String(s.updateInterval) } : null,
    ].filter((c): c is NonNullable<typeof c> => c !== null),
    toSyntheticExisting: (s, targetId) => ({
      id: '', targetId, targetName: targetNamesById.get(targetId) ?? s.target,
      behavior: s.behavior, updateInterval: s.updateInterval, managed: false,
    }),
  })

  return {
    rules: rulePlan.created,
    remoteRuleSets: setPlan.created,
    ruleUpdates: rulePlan.updates,
    remoteRuleSetUpdates: setPlan.updates,
    skippedRules: parsed.skippedRules + rulePlan.skipped + setPlan.skipped,
    duplicateRules: rulePlan.duplicates,
    duplicateRemoteRuleSets: setPlan.duplicates,
    conflictingRules: rulePlan.conflicts,
    conflictingRemoteRuleSets: setPlan.conflicts,
    unmappedTargets: [...unmappedTargets].sort((a, b) => a.localeCompare(b)),
    ruleDiff: rulePlan.diff,
    remoteRuleSetDiff: setPlan.diff,
  }
}

async function reconcileStructuredImportPreview(
  db: D1Database,
  rawContent: string,
  preview: SourceImportPreview,
  workspaceId = DEFAULT_WORKSPACE_ID,
  excludeNodeSourceId?: string,
): Promise<SourceImportPreview> {
  const [plan, nodeDiff] = await Promise.all([
    buildStructuredImportPlan(db, parseStructuredSourceContent(rawContent, preview.detectedFormat), {}, workspaceId),
    buildNodeImportDiff(db, rawContent, preview.detectedFormat, workspaceId, excludeNodeSourceId),
  ])
  const importedObjects: SourceImportPreview['importedObjects'] = [
    ...preview.importedObjects.filter(item => item !== 'rules' && item !== 'remote-rule-sets'),
    ...(plan.rules.length > 0 ? ['rules' as const] : []),
    ...(plan.remoteRuleSets.length > 0 ? ['remote-rule-sets' as const] : []),
  ]
  const preservedOnly: SourceImportPreview['preservedOnly'] = preview.preservedOnly.filter(item => item !== 'rules')
  if ((plan.skippedRules > 0 || plan.conflictingRules > 0) && !preservedOnly.includes('rules')) preservedOnly.unshift('rules')
  if (plan.conflictingRemoteRuleSets > 0 && !preservedOnly.includes('remote-rule-sets')) preservedOnly.push('remote-rule-sets')

  return {
    ...preview,
    importedObjects,
    preservedOnly,
    structured: {
      ...preview.structured,
      rules: plan.rules.length,
      remoteRuleSets: plan.remoteRuleSets.length,
      skippedRules: plan.skippedRules,
      duplicateRules: plan.duplicateRules,
      duplicateRemoteRuleSets: plan.duplicateRemoteRuleSets,
      conflictingRules: plan.conflictingRules,
      conflictingRemoteRuleSets: plan.conflictingRemoteRuleSets,
      unmappedTargets: plan.unmappedTargets,
    },
    diff: {
      nodes: nodeDiff,
      rules: makeImportDiffSection(plan.ruleDiff),
      remoteRuleSets: makeImportDiffSection(plan.remoteRuleSetDiff),
    },
  }
}

const hasImportableStructuredCandidates = (preview: SourceImportPreview) =>
  [preview.diff.rules, preview.diff.remoteRuleSets].some(s => s.counts.new + s.counts.duplicate + s.counts.conflict > 0)

const structuredImportMarker = (sourceId: string) => `[uni-conf:import] source:${sourceId}`
const structuredRuleBaseKey = (type: string, payload: string, noResolve: boolean) =>
  [type.toUpperCase(), payload.trim(), noResolve ? '1' : '0'].join('\u0000')
const structuredRuleLabel = (rule: Pick<StructuredRuleImport, 'type' | 'payload'>) =>
  rule.payload ? `${rule.type},${rule.payload}` : rule.type

const MAX_IMPORT_DIFF_ITEMS = 100

function makeImportDiffSection(items: SourceImportDiffItem[]): SourceImportDiffSection {
  const counts = { new: 0, duplicate: 0, conflict: 0, unmapped: 0 }
  for (const item of items) counts[item.status]++
  return { total: items.length, items: items.slice(0, MAX_IMPORT_DIFF_ITEMS), truncated: items.length > MAX_IMPORT_DIFF_ITEMS, counts }
}

async function buildNodeImportDiff(
  db: D1Database,
  rawContent: string,
  format: SourceFormat,
  workspaceId = DEFAULT_WORKSPACE_ID,
  excludeSourceId?: string,
): Promise<SourceImportDiffSection> {
  const parsed = detectAndParse(rawContent, format)
  const nodes = filterUsableParsedContent(parsed.nodes, parsed.groups).nodes
  if (nodes.length === 0) return makeImportDiffSection([])

  const stmt = excludeSourceId
    ? db.prepare('SELECT name, server, port, protocol, parsed_config FROM nodes WHERE workspace_id = ? AND (source_id IS NULL OR source_id != ?)').bind(workspaceId, excludeSourceId)
    : db.prepare('SELECT name, server, port, protocol, parsed_config FROM nodes WHERE workspace_id = ?').bind(workspaceId)
  const indexes = createNodeDiffIndexes((await stmt.all<NodeDiffRow>()).results)
  const seenIncoming = new Map<string, Set<string>>()
  return makeImportDiffSection(nodes.map((node, index) => ({
    key: `node:${index}:${nodeDiffExactKey(node)}`,
    label: node.name,
    ...classifyNodeImport(node, indexes, seenIncoming),
  })))
}

function normalizeStructuredConflictResolutions(value: unknown):
  | { valid: true; value: Record<string, SourceImportConflictResolution> }
  | { valid: false; error: string } {
  if (value === undefined) return { valid: true, value: {} }
  if (!isPlainRecord(value)) return { valid: false, error: 'structured conflict resolutions must be an object' }
  const entries = Object.entries(value)
  if (entries.length > MAX_IMPORT_DIFF_ITEMS) {
    return { valid: false, error: `structured conflict resolutions cannot exceed ${MAX_IMPORT_DIFF_ITEMS} items` }
  }
  const result = Object.create(null) as Record<string, SourceImportConflictResolution>
  for (const [key, resolution] of entries) {
    if (key.length === 0 || key.length > 1000 || (!key.startsWith('rule:') && !key.startsWith('remote-rule-set:'))) {
      return { valid: false, error: 'invalid structured conflict resolution key' }
    }
    if (resolution !== 'keep-existing' && resolution !== 'use-imported') {
      return { valid: false, error: 'invalid structured conflict resolution value' }
    }
    result[key] = resolution
  }
  return { valid: true, value: result }
}

export default app
