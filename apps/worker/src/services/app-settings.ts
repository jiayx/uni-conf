import {
  ALL_ROUTING_POLICY_SCENARIO_IDS,
  AUTO_NODE_GROUP_TYPE_ORDER,
  DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES,
  DEFAULT_ROUTING_POLICY_SCENARIOS,
  isAutoNodeGroupType,
  isPlainRecord,
  normalizeDnsRealIpDomainList,
} from '@uni-conf/shared'
import type {
  AppSettings,
  AutoNodeGroupType,
  ExportNodeNamingMode,
  Language,
  RoutingPolicyScenarioId,
  RuleSetConversionPolicy,
  ThemePreference,
  UnmatchedTrafficPolicy,
} from '@uni-conf/types'
import { DEFAULT_WORKSPACE_ID } from './workspaces'

export const SETTINGS_ENUMS = {
  language: new Set<Language>(['zh', 'en']),
  theme: new Set<ThemePreference>(['system', 'light', 'dark']),
  unmatchedTrafficPolicy: new Set<UnmatchedTrafficPolicy>(['proxy', 'direct']),
  routingPolicyScenarios: new Set<RoutingPolicyScenarioId>(ALL_ROUTING_POLICY_SCENARIO_IDS),
  exportNodeNamingMode: new Set<ExportNodeNamingMode>([
    'original',
    'region_sequence',
    'source_region_sequence',
    'smart',
  ]),
  ruleSetConversionPolicy: new Set<RuleSetConversionPolicy>(['compatible', 'strict']),
} as const

const DEFAULT_AUTO_NODE_GROUP_TYPES: AutoNodeGroupType[] = ['url-test']

export async function getAppSettings(
  db: D1Database,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<AppSettings> {
  const row = await db.prepare('SELECT * FROM app_settings WHERE id = ?')
    .bind(workspaceId)
    .first<Record<string, unknown>>()

  if (!row) throw new Error('Application settings are not initialized')

  return {
    language: normalizeLanguage(row.language),
    theme: normalizeTheme(row.theme),
    unmatchedTrafficPolicy: normalizeUnmatchedTrafficPolicy(row.unmatched_traffic_policy),
    routingPolicyScenarios: normalizeRoutingPolicyScenarios(row.routing_policy_scenarios),
    routingOutletPreferences: normalizeOptionalStringMap(row.routing_outlet_preferences),
    exportNodeNamingMode: normalizeExportNodeNamingMode(row.export_node_naming_mode),
    dnsRealIpDomains: normalizeDnsRealIpDomains(row.dns_real_ip_domains),
    showCompatibilityWarnings: normalizeBooleanDefault(row.show_compatibility_warnings, true),
    ruleSetConversionPolicy: normalizeRuleSetConversionPolicy(row.rule_set_conversion_policy),
    enableAutoRefresh: normalizeBooleanDefault(row.enable_auto_refresh, true),
    autoRefreshInterval: normalizePositiveInteger(
      row.auto_refresh_interval,
      DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES,
    ),
    autoNodeGroupsEnabled: normalizeBooleanDefault(row.auto_node_groups_enabled, true),
    autoNodeGroupTypes: normalizeAutoNodeGroupTypes(row.auto_node_group_types),
    autoNodeGroupKeys: normalizeOptionalStringList(row.auto_node_group_keys),
    autoNodeGroupIncludeFlag: normalizeBooleanDefault(row.auto_node_group_include_flag, true),
  }
}

function normalizeEnum<T extends string>(value: unknown, allowed: ReadonlySet<T>, fallback: T): T {
  return typeof value === 'string' && allowed.has(value as T) ? (value as T) : fallback
}

export const normalizeLanguage = (value: unknown): Language => normalizeEnum(value, SETTINGS_ENUMS.language, 'zh')
export const normalizeTheme = (value: unknown): ThemePreference => normalizeEnum(value, SETTINGS_ENUMS.theme, 'system')
export const normalizeUnmatchedTrafficPolicy = (value: unknown): UnmatchedTrafficPolicy =>
  normalizeEnum(value, SETTINGS_ENUMS.unmatchedTrafficPolicy, 'proxy')
export const normalizeExportNodeNamingMode = (value: unknown): ExportNodeNamingMode =>
  normalizeEnum(value, SETTINGS_ENUMS.exportNodeNamingMode, 'smart')
export const normalizeRuleSetConversionPolicy = (value: unknown): RuleSetConversionPolicy =>
  normalizeEnum(value, SETTINGS_ENUMS.ruleSetConversionPolicy, 'compatible')

export function normalizeRoutingPolicyScenarios(value: unknown): RoutingPolicyScenarioId[] {
  const rawItems = parseArrayValue(value)
  if (!rawItems) return [...DEFAULT_ROUTING_POLICY_SCENARIOS]
  const selected = new Set(
    rawItems.filter((item): item is RoutingPolicyScenarioId =>
      typeof item === 'string' && SETTINGS_ENUMS.routingPolicyScenarios.has(item as RoutingPolicyScenarioId)),
  )
  return ALL_ROUTING_POLICY_SCENARIO_IDS.filter(id => selected.has(id))
}

export function normalizeDnsRealIpDomains(value: unknown): string[] {
  return normalizeDnsRealIpDomainList(parseArrayValue(value) ?? []) ?? []
}

export function normalizeBooleanDefault(value: unknown, defaultValue: boolean): boolean {
  if (value === null || value === undefined) return defaultValue
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(normalized)) return true
    if (['0', 'false', 'no', 'off'].includes(normalized)) return false
  }
  return defaultValue
}

export function normalizePositiveInteger(value: unknown, defaultValue: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : defaultValue
}

export function normalizeAutoNodeGroupTypes(value: unknown): AutoNodeGroupType[] {
  if (value === null || value === undefined) return DEFAULT_AUTO_NODE_GROUP_TYPES
  const rawItems = parseArrayValue(value)
  if (!rawItems) return DEFAULT_AUTO_NODE_GROUP_TYPES
  if (rawItems.length === 0) return []
  const uniqueTypes = [...new Set(rawItems.map(item => (typeof item === 'string' ? item : '')).filter(isAutoNodeGroupType))]
  return uniqueTypes.length > 0
    ? AUTO_NODE_GROUP_TYPE_ORDER.filter(type => uniqueTypes.includes(type))
    : DEFAULT_AUTO_NODE_GROUP_TYPES
}

export function normalizeOptionalStringList(value: unknown): string[] | undefined {
  if (value === null || value === undefined) return undefined
  return (parseArrayValue(value) ?? [])
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
}

function normalizeOptionalStringMap(value: unknown): Record<string, string> | undefined {
  if (value === null || value === undefined) return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value) } catch { return undefined }
  }
  if (!isPlainRecord(parsed)) return undefined
  const entries = Object.entries(parsed)
    .map(([key, item]) => [key.trim(), typeof item === 'string' ? item.trim() : ''] as const)
    .filter(([key, item]) => key && item)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function parseArrayValue(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string') return undefined
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}
