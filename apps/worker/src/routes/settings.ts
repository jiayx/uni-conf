import { Hono } from 'hono'
import type { Env } from '../types'
import type { AppSettingsPatch } from '@uni-conf/types'
import { now } from '../db/helpers'
import { getAppSettings, SETTINGS_ENUMS } from '../services/app-settings'
import { syncAutoNodeGroups } from '../services/auto-node-groups'
import { syncRoutingPolicyGroups } from '../services/routing-policy-groups'
import { ensureDefaultRemoteRuleSets } from '../services/default-rule-sets'
import {
  isAutoNodeGroupType,
  isCanonicalAutoNodeGroupKey,
  isPlainRecord,
  normalizeDnsRealIpDomainList,
} from '@uni-conf/shared'
import { DEFAULT_WORKSPACE_ID, requestWorkspaceId } from '../services/workspaces'

const app = new Hono<{ Bindings: Env }>()

type SettingsSqlValue = string | number | null

export interface SettingsUpdate {
  sql: string
  values: SettingsSqlValue[]
}

interface SettingFieldSpec<K extends keyof AppSettingsPatch = keyof AppSettingsPatch> {
  key: K
  column: string
  error: string
  isValid: (value: NonNullable<AppSettingsPatch[K]> | null) => boolean
  toSql: (value: AppSettingsPatch[K]) => SettingsSqlValue
}

const isBool = (v: unknown): boolean => typeof v === 'boolean'
const toBoolSql = (v: unknown): number => (v ? 1 : 0)
const toJsonSql = (v: unknown): string => JSON.stringify(v)
const toNullableJsonSql = (v: unknown): string | null => (v === null ? null : JSON.stringify(v))

const SETTING_FIELDS: readonly SettingFieldSpec[] = [
  { key: 'language', column: 'language', error: 'invalid language', isValid: v => SETTINGS_ENUMS.language.has(v as never), toSql: v => v as string },
  { key: 'theme', column: 'theme', error: 'invalid theme', isValid: v => SETTINGS_ENUMS.theme.has(v as never), toSql: v => v as string },
  { key: 'unmatchedTrafficPolicy', column: 'unmatched_traffic_policy', error: 'invalid unmatched traffic policy', isValid: v => SETTINGS_ENUMS.unmatchedTrafficPolicy.has(v as never), toSql: v => v as string },
  {
    key: 'routingPolicyScenarios',
    column: 'routing_policy_scenarios',
    error: 'invalid routing policy scenarios',
    isValid: v => Array.isArray(v) && new Set(v).size === v.length && v.every(s => SETTINGS_ENUMS.routingPolicyScenarios.has(s as never)),
    toSql: toJsonSql,
  },
  {
    key: 'routingOutletPreferences',
    column: 'routing_outlet_preferences',
    error: 'invalid routing outlet preferences',
    isValid: v => v === null || (isPlainRecord(v) && Object.entries(v).every(([k, val]) => Boolean(k.trim()) && isRoutingOutletPreferenceRef(val))),
    toSql: toNullableJsonSql,
  },
  { key: 'exportNodeNamingMode', column: 'export_node_naming_mode', error: 'invalid export node naming mode', isValid: v => SETTINGS_ENUMS.exportNodeNamingMode.has(v as never), toSql: v => v as string },
  {
    key: 'dnsRealIpDomains',
    column: 'dns_real_ip_domains',
    error: 'invalid DNS real-IP domains',
    isValid: v => normalizeDnsRealIpDomainList(v) !== undefined,
    toSql: v => JSON.stringify(normalizeDnsRealIpDomainList(v)!),
  },
  { key: 'showCompatibilityWarnings', column: 'show_compatibility_warnings', error: 'invalid compatibility warnings setting', isValid: isBool, toSql: toBoolSql },
  { key: 'ruleSetConversionPolicy', column: 'rule_set_conversion_policy', error: 'invalid rule set conversion policy', isValid: v => SETTINGS_ENUMS.ruleSetConversionPolicy.has(v as never), toSql: v => v as string },
  { key: 'enableAutoRefresh', column: 'enable_auto_refresh', error: 'invalid auto refresh setting', isValid: isBool, toSql: toBoolSql },
  { key: 'autoRefreshInterval', column: 'auto_refresh_interval', error: 'invalid auto refresh interval', isValid: v => typeof v === 'number' && Number.isInteger(v) && v >= 5, toSql: v => v as number },
  { key: 'autoNodeGroupsEnabled', column: 'auto_node_groups_enabled', error: 'invalid auto node groups enabled', isValid: isBool, toSql: toBoolSql },
  { key: 'autoNodeGroupTypes', column: 'auto_node_group_types', error: 'invalid auto node group type', isValid: v => Array.isArray(v) && v.every(isAutoNodeGroupType), toSql: toJsonSql },
  {
    key: 'autoNodeGroupKeys',
    column: 'auto_node_group_keys',
    error: 'invalid auto node group key',
    isValid: v => v === null || (Array.isArray(v) && v.every(isCanonicalAutoNodeGroupKey)),
    toSql: toNullableJsonSql,
  },
  { key: 'autoNodeGroupIncludeFlag', column: 'auto_node_group_include_flag', error: 'invalid auto node group include flag', isValid: isBool, toSql: toBoolSql },
]

const FIELD_BY_KEY = new Map(SETTING_FIELDS.map(spec => [spec.key as string, spec]))

app.get('/', async (c) => {
  return c.json({ success: true, data: await getAppSettings(c.env.DB, requestWorkspaceId(c)) })
})

app.put('/', async (c) => {
  const rawBody = await c.req.json<unknown>()
  const validationError = validateSettingsPatch(rawBody)
  if (validationError) return c.json({ success: false, error: validationError }, 400)
  const body = rawBody as AppSettingsPatch
  const ts = now()
  const workspaceId = requestWorkspaceId(c)
  const update = buildSettingsUpdate(body, ts, workspaceId)
  await c.env.DB.prepare(update.sql).bind(...update.values).run()

  const autoGroupsChanged = body.autoNodeGroupsEnabled !== undefined
    || body.autoNodeGroupTypes !== undefined
    || body.autoNodeGroupKeys !== undefined
    || body.autoNodeGroupIncludeFlag !== undefined
  if (autoGroupsChanged) await syncAutoNodeGroups(c.env.DB, ts, workspaceId)
  if (
    autoGroupsChanged
    || body.unmatchedTrafficPolicy !== undefined
    || body.routingPolicyScenarios !== undefined
    || body.routingOutletPreferences !== undefined
  ) {
    await syncRoutingPolicyGroups(c.env.DB, ts, workspaceId)
    const effectiveSettings = await getAppSettings(c.env.DB, workspaceId)
    await ensureDefaultRemoteRuleSets(c.env.DB, ts, effectiveSettings.unmatchedTrafficPolicy, undefined, workspaceId)
  }

  return c.json({ success: true, data: await getAppSettings(c.env.DB, workspaceId) })
})

export function buildSettingsUpdate(
  body: AppSettingsPatch,
  ts: string,
  workspaceId = DEFAULT_WORKSPACE_ID,
): SettingsUpdate {
  const assignments: string[] = []
  const values: SettingsSqlValue[] = []
  for (const spec of SETTING_FIELDS) {
    const value = body[spec.key]
    if (value !== undefined) {
      assignments.push(`${spec.column} = ?`)
      values.push(spec.toSql(value))
    }
  }
  assignments.push('updated_at = ?')
  values.push(ts, workspaceId)
  return {
    sql: `UPDATE app_settings SET ${assignments.join(', ')} WHERE id = ?`,
    values,
  }
}

export function validateSettingsPatch(value: unknown): string | null {
  if (!isPlainRecord(value)) return 'settings patch must be a JSON object'
  const keys = Object.keys(value)
  if (keys.length === 0) return 'settings patch must include at least one field'
  const unknownKey = keys.find(key => !FIELD_BY_KEY.has(key))
  if (unknownKey) return `unknown settings field: ${unknownKey}`

  for (const spec of SETTING_FIELDS) {
    const fieldValue = value[spec.key]
    if (fieldValue !== undefined && !spec.isValid(fieldValue as never)) {
      return spec.error
    }
  }
  return null
}

function isRoutingOutletPreferenceRef(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('group:')) return Boolean(trimmed.slice('group:'.length).trim())
  if (trimmed.startsWith('auto:')) return isCanonicalAutoNodeGroupKey(trimmed.slice('auto:'.length))
  return false
}

export default app
