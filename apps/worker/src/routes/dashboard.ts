import { Hono } from 'hono'
import type { DashboardSourceSummary, SourceType } from '@uni-conf/types'
import type { Env } from '../types'
import { enabledNodeRowsQuery } from '../services/enabled-node-rows'
import { getAppSettings } from '../services/app-settings'
import { getExportConfigById } from '../export-data'
import { defaultExportConfigId, requestWorkspaceId } from '../services/workspaces'

const app = new Hono<{ Bindings: Env }>()

interface DashboardSourceRow {
  id: string
  name: string
  type: SourceType
  enabled: number | boolean
  node_count: number
  last_updated: string | null
  last_refresh_error: string | null
}

app.get('/stats', async (c) => {
  const workspaceId = requestWorkspaceId(c)
  const [defaultExportConfig, settings] = await Promise.all([
    getExportConfigById(c.env.DB, defaultExportConfigId(workspaceId), workspaceId),
    getAppSettings(c.env.DB, workspaceId),
  ])
  if (!defaultExportConfig) throw new Error('Default export config is not initialized')
  const [
    sourceCount,
    sourceRefreshFailureCount,
    nodeCount,
    enabledNodeCount,
    collectionCount,
    groupCount,
    ruleCount,
    enabledRemoteRuleSetCount,
    exportConfigCount,
    lastRefresh,
    sourceRows,
  ] = await Promise.all([
    count(c.env.DB, 'sources', workspaceId, "type <> 'manual'"),
    count(c.env.DB, 'sources', workspaceId, "type = 'url' AND last_refresh_error IS NOT NULL AND TRIM(last_refresh_error) <> ''"),
    count(c.env.DB, 'nodes', workspaceId),
    countEnabledExportNodes(c.env.DB, workspaceId),
    count(c.env.DB, 'collections', workspaceId),
    count(c.env.DB, 'groups', workspaceId),
    count(c.env.DB, 'rules', workspaceId),
    count(c.env.DB, 'remote_rule_sets', workspaceId, 'enabled = 1'),
    count(c.env.DB, 'export_configs', workspaceId),
    c.env.DB.prepare("SELECT MAX(last_updated) as last_refreshed_at FROM sources WHERE workspace_id = ? AND type = 'url'")
      .bind(workspaceId)
      .first<{ last_refreshed_at: string | null }>(),
    c.env.DB.prepare(`
      SELECT id, name, type, enabled, node_count, last_updated, last_refresh_error
      FROM sources
      WHERE workspace_id = ? AND type <> 'manual'
      ORDER BY CASE WHEN last_refresh_error IS NOT NULL AND TRIM(last_refresh_error) <> '' THEN 0 ELSE 1 END, updated_at DESC
      LIMIT 6
    `)
      .bind(workspaceId)
      .all<DashboardSourceRow>(),
  ])

  const sources: DashboardSourceSummary[] = (sourceRows.results ?? []).map(row => ({
    id: row.id,
    name: row.name,
    type: row.type,
    enabled: Boolean(row.enabled),
    nodeCount: Number(row.node_count ?? 0),
    lastUpdated: row.last_updated ?? undefined,
    lastRefreshError: row.last_refresh_error && row.last_refresh_error.trim()
      ? row.last_refresh_error
      : undefined,
  }))

  return c.json({
    success: true,
    data: {
      sourceCount,
      sourceRefreshFailureCount,
      nodeCount,
      enabledNodeCount,
      collectionCount,
      groupCount,
      ruleCount,
      enabledRemoteRuleSetCount,
      exportConfigCount,
      defaultExportToken: defaultExportConfig.token,
      defaultExportName: defaultExportConfig.name,
      defaultExportFormat: defaultExportConfig.format,
      defaultExportEnabled: defaultExportConfig.enabled,
      lastRefreshedAt: lastRefresh?.last_refreshed_at ?? undefined,
      unmatchedTrafficPolicy: settings.unmatchedTrafficPolicy,
      activeScenarioCount: settings.routingPolicyScenarios.length,
      sources,
    },
  })
})

async function count(db: D1Database, table: string, workspaceId: string, where?: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) as count FROM ${table} WHERE workspace_id = ?${where ? ` AND ${where}` : ''}`)
    .bind(workspaceId)
    .first<{ count: number }>()
  return row?.count ?? 0
}

async function countEnabledExportNodes(db: D1Database, workspaceId: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) as count FROM (${enabledNodeRowsQuery(undefined, workspaceId)}) enabled_nodes`)
    .first<{ count: number }>()
  return row?.count ?? 0
}

export default app
