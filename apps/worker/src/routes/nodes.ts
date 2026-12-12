import { Hono } from 'hono'
import type { Env } from '../types'
import { jsonParse, mapNode, newId, now } from '../db/helpers'
import type { ProxyProtocol } from '@uni-conf/types'
import { ensureZeroSetupDefaults } from '../services/zero-setup'
import { isUsableProxyProtocol, missingRequiredProtocolFields } from '../services/protocol-validation'
import { parseRawLines } from '../services/source-parser'
import {
  executeBatchEnabled,
  normalizeNullableText,
  normalizeOptionalText,
  normalizeStringList,
  validateBatchEnabledInput,
  validateOptionalBooleanFields,
} from '../services/request-validation'
import {
  buildNodeRecognitionTags,
  buildStructuredProxyConfig,
  detectCountry,
  isPlainRecord,
  MAX_NODE_BATCH_SELECTION,
  MAX_NODE_SEARCH_LENGTH,
} from '@uni-conf/shared'
import { requestWorkspaceId, workspaceEntityId } from '../services/workspaces'
import { nodeToSubscriptionUri } from '../generators/node-subscription'

const app = new Hono<{ Bindings: Env }>()

type ManualNodeCreateBody = {
  sourceId?: string
  uri?: string
  name?: string
  protocol?: ProxyProtocol
  server?: string
  port?: number
  country?: string
  countryCode?: string
  enabled?: boolean
  tags?: string[]
  notes?: string
  rawConfig?: Record<string, unknown>
  parsedConfig?: Record<string, unknown>
}

type ResolvedManualNodeInput = Required<Pick<ManualNodeCreateBody, 'name' | 'protocol' | 'server' | 'port'>> &
  Pick<ManualNodeCreateBody, 'sourceId' | 'country' | 'countryCode' | 'enabled' | 'tags' | 'notes' | 'rawConfig' | 'parsedConfig'>

app.get('/', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const query = c.req.query()
  const search = normalizeNodeSearchQuery(query.search)
  const page = Math.max(1, parseInt(query.page ?? '1', 10))
  const pageSize = Math.min(200, Math.max(1, parseInt(query.pageSize ?? '50', 10)))

  const conditions: string[] = ['workspace_id = ?']
  const bindings: unknown[] = [workspaceId]
  for (const [col, val] of [
    ['source_id', query.sourceId],
    ['protocol', query.protocol],
    ['country_code', query.countryCode],
  ] as const) {
    if (val) { conditions.push(`${col} = ?`); bindings.push(val) }
  }
  if (query.enabled !== undefined) {
    conditions.push('enabled = ?')
    bindings.push(query.enabled === 'true' || query.enabled === '1' ? 1 : 0)
  }
  if (search) {
    conditions.push('instr(lower(name), lower(?)) > 0')
    bindings.push(search)
  }

  const where = `WHERE ${conditions.join(' AND ')}`
  const countRow = await c.env.DB.prepare(`SELECT COUNT(*) as total FROM nodes ${where}`)
    .bind(...bindings)
    .first<{ total: number }>()
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM nodes ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
  )
    .bind(...bindings, pageSize, (page - 1) * pageSize)
    .all<Record<string, unknown>>()

  return c.json({
    success: true,
    data: {
      items: results.map(row => toNodeSummary(mapNode(row))),
      total: countRow?.total ?? 0,
      page,
      pageSize,
    },
  })
})

export function toNodeSummary(node: ReturnType<typeof mapNode>): ReturnType<typeof mapNode> {
  return {
    ...node,
    rawConfig: {},
    parsedConfig: {
      protocol: node.protocol,
      server: node.server,
      port: node.port,
      tls: node.parsedConfig.tls,
      network: node.parsedConfig.network,
      extra: {},
    },
  }
}

export function normalizeNodeSearchQuery(value: string | undefined): string {
  return (value ?? '').trim().slice(0, MAX_NODE_SEARCH_LENGTH)
}

app.post('/', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const body = await c.req.json<ManualNodeCreateBody>()
  const booleanError = validateOptionalBooleanFields(body, ['enabled'])
  if (booleanError) return c.json({ success: false, error: booleanError }, 400)
  const input = resolveManualNodeInput(body)
  if (!input) {
    return c.json({ success: false, error: 'valid uri or name, protocol, server, and port are required' }, 400)
  }
  const missingFields = missingRequiredProtocolFields(input.protocol, input.parsedConfig, input.rawConfig)
  if (missingFields.length > 0) {
    return c.json({ success: false, error: `missing required protocol fields: ${missingFields.join(', ')}` }, 400)
  }

  const id = newId()
  const ts = now()
  const manualSourceId = workspaceEntityId(workspaceId, 'manual')
  const sourceId = input.sourceId?.trim() || manualSourceId

  const source = await c.env.DB.prepare('SELECT id FROM sources WHERE id = ? AND workspace_id = ?')
    .bind(sourceId, workspaceId)
    .first()
  if (!source) {
    if (sourceId !== manualSourceId) return c.json({ success: false, error: 'Source not found' }, 404)
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO sources (id, name, type, url, format, enabled, node_count, last_updated, update_interval, user_agent, notes, tags, created_at, updated_at, workspace_id)
       VALUES (?, 'Manual Nodes', 'manual', NULL, 'raw', 1, 0, NULL, 0, NULL, NULL, '[]', ?, ?, ?)`,
    ).bind(manualSourceId, ts, ts, workspaceId).run()
  }

  const rawConfig = input.rawConfig ?? {}
  const parsedConfig = input.parsedConfig ?? {
    protocol: input.protocol,
    server: input.server,
    port: input.port,
    extra: {},
  }

  await c.env.DB.prepare(
    `INSERT INTO nodes (id, source_id, name, protocol, server, port, country, country_code, enabled, tags, notes, raw_config, parsed_config, is_manual, created_at, updated_at, workspace_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).bind(
    id, sourceId, input.name, input.protocol, input.server, input.port,
    input.country ?? null, input.countryCode ?? null, input.enabled !== false ? 1 : 0,
    JSON.stringify(input.tags ?? []), input.notes ?? null,
    JSON.stringify(rawConfig), JSON.stringify(parsedConfig), ts, ts, workspaceId,
  ).run()

  await updateSourceNodeCount(c.env.DB, sourceId, ts, workspaceId)
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)

  const row = await c.env.DB.prepare('SELECT * FROM nodes WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapNode(row!) }, 201)
})

app.put('/batch-enabled', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const validation = validateNodeBatchEnabledInput(await c.req.json<unknown>())
  if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)

  const result = await executeBatchEnabled(c.env.DB, 'nodes', workspaceId, validation.ids, validation.enabled)
  if (!result.ok) {
    return c.json({ success: false, error: `nodes not found: ${result.missingIds.slice(0, 10).join(', ')}` }, 404)
  }
  await ensureZeroSetupDefaults(c.env.DB, result.ts, workspaceId)
  return c.json({
    success: true,
    data: { ids: validation.ids, enabled: validation.enabled, updatedCount: validation.ids.length },
  })
})

export const validateNodeBatchEnabledInput = (value: unknown) =>
  validateBatchEnabledInput(value, 'node', MAX_NODE_BATCH_SELECTION)

app.get('/:id/uri', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM nodes WHERE id = ? AND workspace_id = ?')
    .bind(c.req.param('id'), requestWorkspaceId(c))
    .first<Record<string, unknown>>()
  if (!row) return c.json({ success: false, error: 'Node not found' }, 404)
  const uri = nodeToSubscriptionUri(row)
  if (!uri) {
    return c.json({ success: false, error: 'This node protocol cannot be represented as a share URI' }, 422)
  }
  return c.json({ success: true, data: { uri } })
})

app.get('/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM nodes WHERE id = ? AND workspace_id = ?')
    .bind(c.req.param('id'), requestWorkspaceId(c))
    .first<Record<string, unknown>>()
  if (!row) return c.json({ success: false, error: 'Node not found' }, 404)
  return c.json({ success: true, data: mapNode(row) })
})

app.put('/:id', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const id = c.req.param('id')
  const existing = await c.env.DB.prepare('SELECT * FROM nodes WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  if (!existing) return c.json({ success: false, error: 'Node not found' }, 404)

  const body = await c.req.json<Record<string, unknown>>()
  const ts = now()
  if (!existing.is_manual) {
    if (Object.keys(body).length !== 1 || typeof body.enabled !== 'boolean') {
      return c.json(
        { success: false, error: 'Subscription nodes can only be enabled or disabled. Edit or refresh the source instead.' },
        403,
      )
    }
    await c.env.DB.prepare('UPDATE nodes SET enabled = ?, updated_at = ? WHERE id = ? AND workspace_id = ?')
      .bind(body.enabled ? 1 : 0, ts, id, workspaceId)
      .run()
  } else {
    const validation = validateManualNodeUpdate(body)
    if (!validation.valid) return c.json({ success: false, error: validation.error }, 400)
    const nextProtocol = validation.protocol ?? (existing.protocol as ProxyProtocol)
    const nextServer = validation.server ?? String(existing.server)
    const nextPort = validation.port ?? Number(existing.port)
    const nextName = validation.name ?? String(existing.name)
    const detectedCountry = validation.name !== undefined ? detectCountry(nextName) : undefined
    const nextParsedConfig = {
      ...(validation.parsedConfig ?? parseRecordValue(existing.parsed_config) ?? {}),
      protocol: nextProtocol,
      server: nextServer,
      port: nextPort,
    }
    const nextRawConfig = validation.rawConfig ?? parseRecordValue(existing.raw_config) ?? {}
    const missingFields = missingRequiredProtocolFields(nextProtocol, nextParsedConfig, nextRawConfig)
    if (missingFields.length > 0) {
      return c.json({ success: false, error: `missing required protocol fields: ${missingFields.join(', ')}` }, 400)
    }

    await c.env.DB.prepare(
      `UPDATE nodes SET
        name = ?, protocol = ?, server = ?, port = ?, country = ?, country_code = ?,
        enabled = ?, tags = ?, notes = ?, raw_config = ?, parsed_config = ?, updated_at = ?
       WHERE id = ? AND workspace_id = ?`,
    ).bind(
      nextName,
      validation.protocol ?? existing.protocol,
      validation.server ?? existing.server,
      validation.port ?? existing.port,
      validation.country !== undefined ? validation.country : detectedCountry?.country ?? existing.country,
      validation.countryCode !== undefined ? validation.countryCode : detectedCountry?.countryCode ?? existing.country_code,
      validation.enabled !== undefined ? (validation.enabled ? 1 : 0) : existing.enabled,
      validation.tags !== undefined ? JSON.stringify(validation.tags) : validation.name !== undefined ? JSON.stringify(buildNodeRecognitionTags(nextName)) : existing.tags,
      validation.notes !== undefined ? validation.notes : existing.notes,
      validation.rawConfig !== undefined ? JSON.stringify(validation.rawConfig) : existing.raw_config,
      JSON.stringify(nextParsedConfig),
      ts,
      id,
      workspaceId,
    ).run()
  }

  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const updated = await c.env.DB.prepare('SELECT * FROM nodes WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapNode(updated!) })
})

app.delete('/:id', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const id = c.req.param('id')
  const row = await c.env.DB.prepare('SELECT id, source_id, is_manual FROM nodes WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<{ id: string; source_id: string; is_manual: number }>()
  if (!row) return c.json({ success: false, error: 'Node not found' }, 404)
  if (!row.is_manual) {
    return c.json({ success: false, error: 'Cannot delete non-manual node. Disable it or delete source instead.' }, 403)
  }

  await c.env.DB.prepare('DELETE FROM nodes WHERE id = ? AND workspace_id = ?').bind(id, workspaceId).run()
  const ts = now()
  await updateSourceNodeCount(c.env.DB, row.source_id, ts, workspaceId)
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  return c.json({ success: true, data: { id } })
})

async function updateSourceNodeCount(db: D1Database, sourceId: string, ts: string, workspaceId: string): Promise<void> {
  const row = await db.prepare('SELECT COUNT(*) as count FROM nodes WHERE source_id = ? AND workspace_id = ?')
    .bind(sourceId, workspaceId)
    .first<{ count: number }>()
  await db.prepare('UPDATE sources SET node_count = ?, updated_at = ? WHERE id = ? AND workspace_id = ?')
    .bind(row?.count ?? 0, ts, sourceId, workspaceId)
    .run()
}

export function resolveManualNodeInput(body: ManualNodeCreateBody): ResolvedManualNodeInput | null {
  const uri = body.uri?.trim()
  if (uri) {
    const parsed = parseRawLines(uri.split(/\r?\n/))[0]
    if (!parsed) return null
    const nameOverride = normalizeOptionalText(body.name)
    const name = nameOverride ?? parsed.name
    const protocol = body.protocol ?? parsed.protocol
    const server = normalizeOptionalText(body.server) ?? parsed.server
    const port = body.port !== undefined ? normalizePort(body.port) : parsed.port
    const detectedCountry = nameOverride ? detectCountry(name) : null
    const tags = body.tags !== undefined
      ? normalizeStringList(body.tags)
      : nameOverride ? buildNodeRecognitionTags(name) : parsed.tags
    if (!name || !isUsableProxyProtocol(protocol) || !server || port === null || !tags) return null

    return {
      sourceId: body.sourceId,
      name,
      protocol,
      server,
      port,
      country: body.country ?? detectedCountry?.country ?? parsed.country,
      countryCode: body.countryCode ?? detectedCountry?.countryCode ?? parsed.countryCode,
      enabled: body.enabled,
      tags,
      notes: body.notes,
      rawConfig: body.rawConfig ?? { ...parsed.rawConfig, sourceFormat: 'uri', uri },
      parsedConfig: body.parsedConfig ?? parsed.parsedConfig as unknown as Record<string, unknown>,
    }
  }

  const name = normalizeOptionalText(body.name)
  const server = normalizeOptionalText(body.server)
  const port = normalizePort(body.port)
  if (!name || !isUsableProxyProtocol(body.protocol) || !server || port === null) return null
  const countryInfo = detectCountry(name)
  return {
    sourceId: body.sourceId,
    name,
    protocol: body.protocol,
    server,
    port,
    country: body.country ?? countryInfo?.country,
    countryCode: body.countryCode ?? countryInfo?.countryCode,
    enabled: body.enabled,
    tags: normalizeStringList(body.tags) ?? buildNodeRecognitionTags(name),
    notes: body.notes,
    rawConfig: body.rawConfig,
    parsedConfig: body.parsedConfig ?? buildStructuredProxyConfig(body.protocol, server, port, body.rawConfig) as unknown as Record<string, unknown>,
  }
}

type ManualNodeUpdateValidation =
  | {
      valid: true
      name?: string
      protocol?: ProxyProtocol
      server?: string
      port?: number
      country?: string | null
      countryCode?: string | null
      enabled?: boolean
      tags?: string[]
      notes?: string | null
      rawConfig?: Record<string, unknown>
      parsedConfig?: Record<string, unknown>
    }
  | { valid: false; error: string }

export function validateManualNodeUpdate(body: Record<string, unknown>): ManualNodeUpdateValidation {
  const boolError = validateOptionalBooleanFields(body, ['enabled'])
  if (boolError) return { valid: false, error: boolError }

  const name = body.name !== undefined ? normalizeOptionalText(body.name) : undefined
  if (body.name !== undefined && !name) return { valid: false, error: 'name is required' }
  const server = body.server !== undefined ? normalizeOptionalText(body.server) : undefined
  if (body.server !== undefined && !server) return { valid: false, error: 'server is required' }
  if (body.protocol !== undefined && !isUsableProxyProtocol(body.protocol)) {
    return { valid: false, error: 'invalid proxy protocol' }
  }
  const port = body.port !== undefined ? normalizePort(body.port) : undefined
  if (port === null) return { valid: false, error: 'port must be an integer between 1 and 65535' }
  const tags = body.tags !== undefined ? normalizeStringList(body.tags) : undefined
  if (tags === null) return { valid: false, error: 'tags must be an array of strings' }
  if (body.rawConfig !== undefined && !isPlainRecord(body.rawConfig)) {
    return { valid: false, error: 'rawConfig must be an object' }
  }
  if (body.parsedConfig !== undefined && !isPlainRecord(body.parsedConfig)) {
    return { valid: false, error: 'parsedConfig must be an object' }
  }

  return {
    valid: true,
    name,
    protocol: body.protocol as ProxyProtocol | undefined,
    server,
    port,
    country: body.country !== undefined ? normalizeNullableText(body.country) : undefined,
    countryCode: body.countryCode !== undefined ? normalizeNullableText(body.countryCode)?.toUpperCase() ?? null : undefined,
    enabled: body.enabled as boolean | undefined,
    tags,
    notes: body.notes !== undefined ? normalizeNullableText(body.notes) : undefined,
    rawConfig: body.rawConfig as Record<string, unknown> | undefined,
    parsedConfig: body.parsedConfig as Record<string, unknown> | undefined,
  }
}

function normalizePort(value: unknown): number | null {
  const port = Number(value)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

function parseRecordValue(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') return jsonParse<Record<string, unknown>>(value) ?? null
  return isPlainRecord(value) ? value : null
}

export default app
