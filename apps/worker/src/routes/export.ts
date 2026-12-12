import { Hono, type Context } from 'hono'
import { mapExportConfig, newId, now } from '../db/helpers'
import { buildExportData, getExportConfigById } from '../export-data'
import { renderExportData } from '../generators/export-renderer'
import { getAppSettings } from '../services/app-settings'
import { ensureDefaultExportConfig, generateExportToken } from '../services/default-export-config'
import { ensureZeroSetupDefaults } from '../services/zero-setup'
import { findBlockingExportWarning, resolveExportWarnings } from '../services/export-validation'
import { exportArtifactWarnings, validateRenderedExport } from '../services/export-artifact-validation'
import type { Env } from '../types'
import type { CompatibilityWarning, ExportConfig, ExportFormat, ExportResult } from '@uni-conf/types'
import { preflightRuleSetConversions } from '../services/rule-set-conversion'
import {
  buildExportDeliveryResponse,
  buildExportRenderOptions,
  prepareExportDelivery,
  resolveExportRuleSetConversionPolicy,
} from '../services/export-delivery'
import { normalizeIdList, validateOptionalBooleanFields } from '../services/request-validation'
import { getExportCapabilityProfile, isExportFormat } from '@uni-conf/shared'
import { defaultExportConfigId, requestWorkspaceId } from '../services/workspaces'

export const exportRouter = new Hono<{ Bindings: Env }>()

const FORMAT_LABELS: Partial<Record<ExportConfig['format'], string>> = {
  mihomo: 'Mihomo / Clash.Meta',
  singbox: 'sing-box',
  loon: 'Loon',
  surge: 'Surge',
  shadowrocket: 'Shadowrocket',
  quantumultx: 'Quantumult X',
  stash: 'Stash',
  egern: 'Egern',
  nodes_base64: '节点订阅 Base64',
  nodes_raw: '节点订阅明文',
}

exportRouter.get('/configs', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  await ensureDefaultExportConfig(c.env.DB, now(), workspaceId)
  const rows = await c.env.DB.prepare('SELECT * FROM export_configs WHERE workspace_id = ? ORDER BY created_at DESC')
    .bind(workspaceId)
    .all()
  return c.json({ success: true, data: (rows.results ?? []).map(mapExportConfig) })
})

exportRouter.post('/configs', async (c) => {
  const body = await c.req.json<Partial<ExportConfig>>()
  if (body.format !== undefined && !isExportFormat(body.format)) {
    return c.json({ success: false, error: 'invalid export format' }, 400)
  }
  const selection = validateExportConfigSelection(body)
  if (!selection.valid) return c.json({ success: false, error: selection.error }, 400)

  const id = newId()
  const ts = now()
  const workspaceId = requestWorkspaceId(c)
  await c.env.DB.prepare(
    `INSERT INTO export_configs (id, name, format, token, enabled, include_collection_ids, include_group_ids, include_rule_ids, include_remote_set_ids, rule_set_conversion_policy, created_at, updated_at, workspace_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      resolveExportConfigName(body.name, body.format),
      body.format ?? 'mihomo',
      generateExportToken(),
      body.enabled !== false ? 1 : 0,
      JSON.stringify(selection.includeCollectionIds),
      JSON.stringify(selection.includeGroupIds),
      JSON.stringify(selection.includeRuleIds),
      JSON.stringify(selection.includeRemoteSetIds),
      selection.ruleSetConversionPolicy ?? null,
      ts,
      ts,
      workspaceId,
    )
    .run()

  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const row = await c.env.DB.prepare('SELECT * FROM export_configs WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapExportConfig(row!) }, 201)
})

export function resolveExportConfigName(name: unknown, format: ExportConfig['format'] | undefined): string {
  if (typeof name === 'string' && name.trim()) return name.trim()
  return `${FORMAT_LABELS[format ?? 'mihomo'] ?? 'Mihomo'} 配置`
}

export function resolveExportConfigUpdateName(
  name: unknown,
  nextFormat: ExportConfig['format'] | undefined,
  existingFormat: ExportConfig['format'],
): string | undefined {
  return name === undefined ? undefined : resolveExportConfigName(name, nextFormat ?? existingFormat)
}

exportRouter.get('/configs/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM export_configs WHERE id = ? AND workspace_id = ?')
    .bind(c.req.param('id'), requestWorkspaceId(c))
    .first<Record<string, unknown>>()
  if (!row) return c.json({ success: false, error: 'Not found' }, 404)
  return c.json({ success: true, data: mapExportConfig(row) })
})

exportRouter.put('/configs/:id', async (c) => {
  const id = c.req.param('id')
  const body = await c.req.json<Partial<ExportConfig>>()
  const ts = now()
  const workspaceId = requestWorkspaceId(c)

  const existing = await c.env.DB.prepare('SELECT * FROM export_configs WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  if (!existing) return c.json({ success: false, error: 'Not found' }, 404)
  if (id === defaultExportConfigId(workspaceId) && Object.keys(body).some(field => field !== 'enabled')) {
    return c.json({ success: false, error: 'Default export config only allows enabled state updates' }, 403)
  }
  if (body.format !== undefined && !isExportFormat(body.format)) {
    return c.json({ success: false, error: 'invalid export format' }, 400)
  }
  const selection = validateExportConfigSelection(body)
  if (!selection.valid) return c.json({ success: false, error: selection.error }, 400)

  const updates: Array<[string, unknown]> = [
    ...(body.name !== undefined ? [['name', resolveExportConfigUpdateName(body.name, body.format, existing.format as ExportConfig['format'])] as [string, unknown]] : []),
    ...(body.format !== undefined ? [['format', body.format] as [string, unknown]] : []),
    ...(body.enabled !== undefined ? [['enabled', body.enabled ? 1 : 0] as [string, unknown]] : []),
    ...(body.includeCollectionIds !== undefined ? [['include_collection_ids', JSON.stringify(selection.includeCollectionIds)] as [string, unknown]] : []),
    ...(body.includeGroupIds !== undefined ? [['include_group_ids', JSON.stringify(selection.includeGroupIds)] as [string, unknown]] : []),
    ...(body.includeRuleIds !== undefined ? [['include_rule_ids', JSON.stringify(selection.includeRuleIds)] as [string, unknown]] : []),
    ...(body.includeRemoteSetIds !== undefined ? [['include_remote_set_ids', JSON.stringify(selection.includeRemoteSetIds)] as [string, unknown]] : []),
    ...(body.ruleSetConversionPolicy !== undefined ? [['rule_set_conversion_policy', selection.ruleSetConversionPolicy ?? null] as [string, unknown]] : []),
  ]
  if (updates.length === 0) return c.json({ success: false, error: 'No fields to update' }, 400)

  const setClause = [...updates.map(([col]) => `${col} = ?`), 'updated_at = ?'].join(', ')
  await c.env.DB.prepare(`UPDATE export_configs SET ${setClause} WHERE id = ? AND workspace_id = ?`)
    .bind(...updates.map(([, val]) => val), ts, id, workspaceId)
    .run()
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const row = await c.env.DB.prepare('SELECT * FROM export_configs WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapExportConfig(row!) })
})

exportRouter.delete('/configs/:id', async (c) => {
  const id = c.req.param('id')
  const workspaceId = requestWorkspaceId(c)
  if (id === defaultExportConfigId(workspaceId)) {
    return c.json({ success: false, error: 'Default export config is managed internally' }, 403)
  }
  const existing = await c.env.DB.prepare('SELECT id FROM export_configs WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first()
  if (!existing) return c.json({ success: false, error: 'Not found' }, 404)
  await c.env.DB.prepare('DELETE FROM export_configs WHERE id = ? AND workspace_id = ?').bind(id, workspaceId).run()
  await ensureZeroSetupDefaults(c.env.DB, now(), workspaceId)
  return c.json({ success: true, data: null })
})

exportRouter.post('/configs/:id/reset-token', async (c) => {
  const id = c.req.param('id')
  const workspaceId = requestWorkspaceId(c)
  const existing = await c.env.DB.prepare('SELECT id, token FROM export_configs WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  if (!existing) return c.json({ success: false, error: 'Not found' }, 404)

  const ts = now()
  const nextToken = generateExportToken()
  await c.env.DB.prepare('UPDATE export_configs SET token = ?, updated_at = ? WHERE id = ? AND workspace_id = ?')
    .bind(nextToken, ts, id, workspaceId)
    .run()
  const previousToken = String(existing.token ?? '')
  if (previousToken) {
    await c.env.DB
      .prepare('UPDATE app_settings SET default_export_token = ?, updated_at = ? WHERE id = ? AND default_export_token = ?')
      .bind(nextToken, ts, workspaceId, previousToken)
      .run()
  }
  await ensureZeroSetupDefaults(c.env.DB, ts, workspaceId)
  const row = await c.env.DB.prepare('SELECT * FROM export_configs WHERE id = ? AND workspace_id = ?')
    .bind(id, workspaceId)
    .first<Record<string, unknown>>()
  return c.json({ success: true, data: mapExportConfig(row!) })
})

async function inspectExport(
  c: Context<{ Bindings: Env }>,
  format: ExportFormat,
  config: ExportConfig,
): Promise<ExportResult | null> {
  const workspaceId = requestWorkspaceId(c)
  const settings = await getAppSettings(c.env.DB, workspaceId)
  const exportData = await buildExportData(c.env.DB, config, format, workspaceId)
  const conversionPreflight = await preflightRuleSetConversions(exportData, format, {
    kv: c.env.KV,
    policy: resolveExportRuleSetConversionPolicy(config, settings.ruleSetConversionPolicy),
  })
  const rendered = renderExportData(
    exportData,
    format,
    await buildExportRenderOptions(c.req.url, config.token, format, settings, c.env.KV),
  )
  if (!rendered) return null
  const warnings = resolveExportWarnings(exportData, format, {
    showCompatibilityWarnings: settings.showCompatibilityWarnings,
  })
  const artifactValidation = validateRenderedExport(format, rendered.content)
  const artifactWarnings = exportArtifactWarnings(artifactValidation)
  const graphBlockingWarning = findBlockingExportWarning(exportData, format)
  const blockingWarnings = [graphBlockingWarning, ...conversionPreflight.blockingWarnings, ...artifactWarnings].filter(
    (warning): warning is CompatibilityWarning => warning !== null,
  )

  return {
    ...rendered,
    format,
    capabilityProfile: getExportCapabilityProfile(format),
    artifactValidation,
    readiness: { ready: blockingWarnings.length === 0, blockingWarnings },
    warnings: [...warnings, ...conversionPreflight.warnings, ...artifactWarnings],
  }
}

exportRouter.get('/preview/:format', async (c) => {
  const format = c.req.param('format')
  if (!isExportFormat(format)) {
    return c.json({ success: false, error: `Unsupported format: ${format}` }, 400)
  }
  const config = await resolveConfig(c, format)
  if (config instanceof Response) return config
  const result = await inspectExport(c, format, config)
  if (!result) return c.json({ success: false, error: `Unsupported format: ${format}` }, 400)
  return c.json({ success: true, data: result })
})

exportRouter.get('/download/:format', async (c) => {
  const format = c.req.param('format')
  if (!isExportFormat(format)) {
    c.header('X-UniConf-Error-Code', 'export_format_invalid')
    return c.json({ success: false, code: 'export_format_invalid', error: `Unsupported format: ${format}` }, 400)
  }
  const config = await resolveConfig(c, format)
  if (config instanceof Response) return config

  const delivery = await prepareExportDelivery({
    db: c.env.DB,
    kv: c.env.KV,
    requestUrl: c.req.url,
    config,
    format,
    workspaceId: requestWorkspaceId(c),
  })
  if (!delivery.ok) {
    c.header('X-UniConf-Error-Code', delivery.code)
    return c.json(
      {
        success: false,
        code: delivery.code,
        error: delivery.message,
        ...(delivery.warnings ? { warnings: delivery.warnings } : {}),
        ...(delivery.artifactValidation ? { artifactValidation: delivery.artifactValidation } : {}),
      },
      delivery.status,
    )
  }
  return buildExportDeliveryResponse(c.req.raw, format, delivery, 'private, no-cache, must-revalidate')
})

async function resolveConfig(c: Context<{ Bindings: Env }>, format: ExportFormat) {
  const workspaceId = requestWorkspaceId(c)
  const configId = c.req.query('configId')
  const config = configId
    ? await getExportConfigById(c.env.DB, configId, workspaceId)
    : await ensureDefaultExportConfig(c.env.DB, now(), workspaceId)
  if (!config) return c.json({ success: false, error: 'Export config not found' }, 404)
  if (!config.enabled) return c.json({ success: false, error: 'Export config is disabled' }, 403)
  if (configId && config.id !== defaultExportConfigId(workspaceId) && config.format !== format) {
    return c.json({ success: false, error: 'Export profile does not support this format' }, 400)
  }
  return config
}

type ExportSelectionValidation =
  | {
      valid: true
      includeCollectionIds: string[]
      includeGroupIds: string[]
      includeRuleIds: string[]
      includeRemoteSetIds: string[]
      ruleSetConversionPolicy?: ExportConfig['ruleSetConversionPolicy']
    }
  | { valid: false; error: string }

export function validateExportConfigSelection(body: Partial<ExportConfig>): ExportSelectionValidation {
  const booleanError = validateOptionalBooleanFields(body, ['enabled'])
  if (booleanError) return { valid: false, error: booleanError }

  const includeCollectionIds = normalizeIdList(body.includeCollectionIds, 'includeCollectionIds')
  if (!includeCollectionIds.valid) return includeCollectionIds
  const includeGroupIds = normalizeIdList(body.includeGroupIds, 'includeGroupIds')
  if (!includeGroupIds.valid) return includeGroupIds
  const includeRuleIds = normalizeIdList(body.includeRuleIds, 'includeRuleIds')
  if (!includeRuleIds.valid) return includeRuleIds
  const includeRemoteSetIds = normalizeIdList(body.includeRemoteSetIds, 'includeRemoteSetIds')
  if (!includeRemoteSetIds.valid) return includeRemoteSetIds

  const policy = body.ruleSetConversionPolicy
  if (policy !== undefined && policy !== null && policy !== 'compatible' && policy !== 'strict') {
    return { valid: false, error: 'ruleSetConversionPolicy must be compatible, strict, or null' }
  }

  return {
    valid: true,
    includeCollectionIds: includeCollectionIds.value ?? [],
    includeGroupIds: includeGroupIds.value ?? [],
    includeRuleIds: includeRuleIds.value ?? [],
    includeRemoteSetIds: includeRemoteSetIds.value ?? [],
    ...(policy !== undefined ? { ruleSetConversionPolicy: policy } : {}),
  }
}
