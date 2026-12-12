import type {
  ProxySource,
  ProxyNode,
  NodeCollection,
  ProxyGroup,
  ProxyRule,
  RemoteRuleSet,
  ExportConfig,
  Workspace,
} from '@uni-conf/types'

export function jsonParse<T>(text: string | null): T | null {
  if (text == null) return null
  try { return JSON.parse(text) as T } catch { return null }
}

export const newId = (): string => crypto.randomUUID()
export const now = (): string => new Date().toISOString()

const opt = <T>(v: unknown): T | undefined => (v as T | null) ?? undefined
const jsonArr = <T>(v: unknown): T[] => jsonParse<T[]>(v as string | null) ?? []

export function mapWorkspace(row: Record<string, unknown>): Workspace {
  return {
    id: String(row.id),
    name: String(row.name),
    isDefault: Boolean(row.is_default),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export function mapSource(row: Record<string, unknown>): ProxySource {
  return {
    id: row.id as string,
    name: row.name as string,
    type: row.type as ProxySource['type'],
    url: opt<string>(row.url),
    format: row.format as ProxySource['format'],
    enabled: Boolean(row.enabled),
    nodeCount: row.node_count as number,
    lastUpdated: opt<string>(row.last_updated),
    lastRefreshError: opt<string>(row.last_refresh_error),
    updateInterval: opt<number>(row.update_interval),
    userAgent: opt<string>(row.user_agent),
    notes: opt<string>(row.notes),
    tags: jsonArr<string>(row.tags),
    groups: jsonParse<ProxySource['groups']>(row.source_groups as string | null) ?? [],
    rawContent: opt<string>(row.raw_content),
    uploadBytes: opt<number>(row.upload_bytes),
    downloadBytes: opt<number>(row.download_bytes),
    totalBytes: opt<number>(row.total_bytes),
    expireTime: opt<number>(row.expire_time),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }
}

export function mapNode(row: Record<string, unknown>): ProxyNode {
  return {
    id: row.id as string,
    sourceId: row.source_id as string,
    name: row.name as string,
    protocol: row.protocol as ProxyNode['protocol'],
    server: row.server as string,
    port: row.port as number,
    country: opt<string>(row.country),
    countryCode: opt<string>(row.country_code),
    enabled: Boolean(row.enabled),
    tags: jsonArr<string>(row.tags),
    notes: opt<string>(row.notes),
    rawConfig: jsonParse<Record<string, unknown>>(row.raw_config as string | null) ?? {},
    parsedConfig: jsonParse<ProxyNode['parsedConfig']>(row.parsed_config as string | null) ?? {
      protocol: 'unknown',
      server: row.server as string,
      port: row.port as number,
      extra: {},
    },
    isManual: Boolean(row.is_manual),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }
}

export function mapCollection(row: Record<string, unknown>): NodeCollection {
  return {
    id: row.id as string,
    name: row.name as string,
    sourceIds: jsonArr<string>(row.source_ids),
    emptySelection: Boolean(row.empty_selection),
    nodeIds: jsonArr<string>(row.node_ids),
    filters: jsonArr<NodeCollection['filters'][number]>(row.filters),
    renames: jsonArr<NodeCollection['renames'][number]>(row.renames),
    dedup: (row.dedup as NodeCollection['dedup']) ?? 'name',
    sort: (row.sort as NodeCollection['sort']) ?? 'country',
    sortCountryOrder: jsonParse<string[]>(row.sort_country_order as string | null) ?? undefined,
    enabled: Boolean(row.enabled),
    notes: opt<string>(row.notes),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }
}

export function mapGroup(row: Record<string, unknown>): ProxyGroup {
  return {
    id: row.id as string,
    name: row.name as string,
    type: row.type as ProxyGroup['type'],
    collectionIds: jsonArr<string>(row.collection_ids),
    groupIds: jsonArr<string>(row.group_ids),
    builtins: jsonArr<ProxyGroup['builtins'][number]>(row.builtins),
    testUrl: opt<string>(row.test_url),
    interval: opt<number>(row.interval),
    tolerance: opt<number>(row.tolerance),
    lazy: row.lazy != null ? Boolean(row.lazy) : undefined,
    enabled: Boolean(row.enabled),
    order: row.sort_order as number,
    isBuiltin: Boolean(row.is_builtin),
    outletRef: (row.outlet_ref as string | null) ?? `group:${row.id as string}`,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }
}

export function mapRule(row: Record<string, unknown>): ProxyRule {
  return {
    id: row.id as string,
    name: opt<string>(row.name),
    type: row.type as ProxyRule['type'],
    payload: row.payload as string,
    noResolve: Boolean(row.no_resolve),
    targetGroupId: row.target_group_id as string,
    enabled: Boolean(row.enabled),
    order: row.sort_order as number,
    notes: opt<string>(row.notes),
    compatibility: jsonArr<ProxyRule['compatibility'][number]>(row.compatibility),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }
}

export function mapRemoteRuleSet(row: Record<string, unknown>): RemoteRuleSet {
  const defaultTargetGroupId = row.target_group_id as string
  const targetOverrideGroupId = opt<string>(row.target_override_group_id)
  return {
    id: row.id as string,
    name: row.name as string,
    url: row.url as string,
    format: row.format as RemoteRuleSet['format'],
    behavior: row.behavior as RemoteRuleSet['behavior'],
    presetSource: opt<RemoteRuleSet['presetSource']>(row.preset_source),
    presetId: opt<string>(row.preset_id),
    sourceOverrides: jsonParse<RemoteRuleSet['sourceOverrides']>(row.source_overrides as string | null) ?? {},
    sourceId: opt<string>(row.source_id),
    sourceRuleSetKey: opt<string>(row.source_rule_set_key),
    sourceMissing: Boolean(row.source_missing),
    defaultTargetGroupId,
    targetOverrideGroupId,
    targetGroupId: targetOverrideGroupId ?? defaultTargetGroupId,
    updateInterval: row.update_interval as number,
    enabled: Boolean(row.enabled),
    sortOrder: (row.sort_order as number | null) ?? 0,
    lastUpdated: opt<string>(row.last_updated),
    notes: opt<string>(row.notes),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }
}

export function mapExportConfig(row: Record<string, unknown>): ExportConfig {
  return {
    id: row.id as string,
    workspaceId: opt<string>(row.workspace_id),
    name: row.name as string,
    format: row.format as ExportConfig['format'],
    token: row.token as string,
    enabled: Boolean(row.enabled),
    includeCollectionIds: jsonArr<string>(row.include_collection_ids),
    includeGroupIds: jsonArr<string>(row.include_group_ids),
    includeRuleIds: jsonArr<string>(row.include_rule_ids),
    includeRemoteSetIds: jsonArr<string>(row.include_remote_set_ids),
    ruleSetConversionPolicy:
      row.rule_set_conversion_policy === 'compatible' || row.rule_set_conversion_policy === 'strict'
        ? row.rule_set_conversion_policy
        : null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }
}

export function chunkValues<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < values.length; i += size) chunks.push(values.slice(i, i + size))
  return chunks
}
