import {
  DEFAULT_HEALTH_CHECK,
  DEFAULT_RULE_TARGET_GROUP_ID,
  isPlainRecord,
  isWorkspaceEntityId,
  readNodeNetworkOptions,
} from '@uni-conf/shared'
import type { ExportDnsPolicy, ProxyGroup, RemoteRuleSet } from '@uni-conf/types'

export type Row = Record<string, unknown>

export type ClientGeneratorOptions = {
  dnsPolicy?: ExportDnsPolicy
  managedRealIpDomains?: string[]
  ruleSetConversionBaseUrl?: string
}

// ─── Health check & DNS / Network defaults ────────────────────────────────────

export const HTTPS_HEALTH_CHECK_URL = 'https://www.gstatic.com/generate_204'

/** Upgrade persisted defaults as well as new groups; preserve custom endpoints. */
export function healthCheckUrl(value?: unknown): string {
  if (value == null || value === DEFAULT_HEALTH_CHECK.testUrl) return HTTPS_HEALTH_CHECK_URL
  return String(value)
}

export const MAINLAND_DNS_BOOTSTRAP = ['223.5.5.5', '119.29.29.29'] as const
export const MAINLAND_DOH_SERVERS = [
  'https://223.5.5.5/dns-query',
  'https://223.6.6.6/dns-query',
  'https://doh.pub/dns-query',
] as const
export const OVERSEAS_DOH_SERVERS = [
  'https://1.1.1.1/dns-query',
  'https://8.8.8.8/dns-query',
] as const

export const RULE_DOWNLOAD_CDN = 'https://testingcf.jsdelivr.net'
export const GEOIP_MMDB_URL = `${RULE_DOWNLOAD_CDN}/gh/Loyalsoldier/geoip@release/Country-without-asn.mmdb`
export const ASN_MMDB_URL = `${RULE_DOWNLOAD_CDN}/gh/Loyalsoldier/geoip@release/GeoLite2-ASN.mmdb`

export const LOCAL_PROXY_BYPASS_ENTRIES = [
  'localhost', '*.local', '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16',
]

export const TUN_EXCLUDED_ROUTE_ENTRIES = [
  '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.168.0.0/16', '224.0.0.0/4', '255.255.255.255/32',
]

/** Use one public GitHub CDN for every client. */
export function ruleDownloadUrl(source: string): string {
  let url: URL
  try { url = new URL(source) } catch { return source }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port) return source
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.startsWith('/gh/')) {
    return `${RULE_DOWNLOAD_CDN}${url.pathname}`
  }
  const parts = url.pathname.slice(1).split('/')
  const [owner, repo] = parts
  if (!owner || !repo) return source
  let rest: string[]
  if (url.hostname === 'raw.githubusercontent.com') rest = parts.slice(2)
  else if (url.hostname === 'github.com' && parts[2] === 'raw') rest = parts.slice(3)
  else return source
  if (rest[0] === 'refs' && (rest[1] === 'heads' || rest[1] === 'tags')) rest = rest.slice(2)
  const [ref, ...path] = rest
  if (!ref || path.length === 0 || path.some(part => !part)) return source
  return `${RULE_DOWNLOAD_CDN}/gh/${owner}/${repo}@${ref}/${path.join('/')}`
}

// ─── Shared parsing & formatting helpers ──────────────────────────────────────

export function safeJsonRecord(value: unknown): Row {
  if (isPlainRecord(value)) return value
  if (typeof value !== 'string' || !value) return {}
  try {
    const parsed = JSON.parse(value) as unknown
    return isPlainRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function asRecordObj(value: unknown): Row {
  return value && typeof value === 'object' ? (value as Row) : {}
}

export function configString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function configStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map(item => item.trim()).filter(Boolean)
  if (typeof value !== 'string') return []
  return value.split(',').map(item => item.trim()).filter(Boolean)
}

export function parseWireGuardReservedBytes(value: unknown): number[] | undefined {
  const bytes = Array.isArray(value)
    ? value.map(Number)
    : typeof value === 'string'
      ? value.split(',').map(item => Number(item.trim()))
      : []
  return bytes.length === 3 && bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    ? bytes
    : undefined
}

export function parseWireGuardAddresses(extra: Row | undefined): {
  addresses: string[]
  ipv4?: string
  ipv6?: string
} {
  const addresses = configStringArray(extra?.ip ?? extra?.localAddress)
  return {
    addresses,
    ipv4: addresses.find(a => !a.includes(':'))?.split('/', 1)[0],
    ipv6: addresses.find(a => a.includes(':'))?.split('/', 1)[0],
  }
}

export function vlessRealityOptions(extra: Row | undefined): { publicKey: string; shortId: string } | null {
  if (!extra) return null
  const nested = isPlainRecord(extra.reality) ? extra.reality : {}
  const publicKey = configString(extra.publicKey) ?? configString(nested.publicKey)
  const shortId = configString(extra.shortId) ?? configString(nested.shortId) ?? ''
  return publicKey ? { publicKey, shortId } : null
}

export function anytlsFingerprint(extra: Row | undefined): string | undefined {
  return (
    configString(extra?.['client-fingerprint'])
    ?? configString(extra?.clientFingerprint)
    ?? configString(extra?.fingerprint)
    ?? configString(extra?.fp)
  )
}

export function nativeObject(rawConfig: unknown, key: string): Row | null {
  if (!isPlainRecord(rawConfig)) return null
  const nested = rawConfig[key]
  return isPlainRecord(nested) ? nested : rawConfig
}

export function quoteIniValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function safeTag(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_')
}

export function optionalBoolean(value: unknown): boolean | undefined {
  return value === undefined ? undefined : Boolean(value)
}

export function compactObject<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T
}

export function parseNodeRow(node: Row) {
  const parsed = safeJsonRecord(node.parsed_config)
  const rawExtra = asRecordObj(parsed.extra)
  const networkOptions = readNodeNetworkOptions(rawExtra)
  const extra: Row = { ...rawExtra, ...networkOptions }
  return {
    name: String(node.name ?? ''),
    server: String(node.server ?? ''),
    port: Number(node.port ?? 0),
    protocol: String(node.protocol ?? ''),
    parsed,
    extra,
    networkOptions,
    password: String(parsed.password ?? ''),
    username: String(extra.username ?? ''),
    uuid: String(parsed.uuid ?? ''),
  }
}

// ─── Group / Rule / Remote rule-set helpers ───────────────────────────────────

export function isNativeOutletGroup(group: { type?: unknown }): boolean {
  return group.type === 'direct' || group.type === 'reject'
}

export function nativePolicyName(group: Row | ProxyGroup): string {
  const type = String(group.type ?? '')
  if (type === 'direct') return 'DIRECT'
  if (type === 'reject') return 'REJECT'
  return String(group.name ?? '')
}

export function defaultPolicy(groups: Row[]): string {
  const group = groups.find(item => isWorkspaceEntityId(String(item.id), DEFAULT_RULE_TARGET_GROUP_ID))
  return group ? nativePolicyName(group) : 'DIRECT'
}

export function resolveRowGroupName(groupId: string, groups: Row[], fallback = ''): string {
  const group = groups.find(item => String(item.id) === groupId)
  return group ? nativePolicyName(group) : fallback || groupId || defaultPolicy(groups)
}

export function filterCollectionNodeNames(
  collectionNodeNames: Record<string, string[]>,
  allowedNames: Set<string>,
): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(collectionNodeNames).map(([collectionId, names]) => [
      collectionId,
      names.filter(name => allowedNames.has(name)),
    ]),
  )
}

export function sortRemoteRuleSets(remoteSets: RemoteRuleSet[]): RemoteRuleSet[] {
  return [...remoteSets].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))
}

export function sortRemoteRuleSetRows(remoteSets: Row[]): Row[] {
  return [...remoteSets].sort(
    (a, b) =>
      Number(a.sort_order ?? 500) - Number(b.sort_order ?? 500)
      || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')),
  )
}

// Manual rules override remote policies. MATCH is a fallback regardless of its
// stored order and must not make later manual or remote rules unreachable.
export function splitOrderedRuleRows(rows: Row[]): { rules: Row[]; finalRule?: Row } {
  const enabled = rows
    .filter(row => row.enabled)
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
  return {
    rules: enabled.filter(row => row.type !== 'MATCH'),
    finalRule: enabled.find(row => row.type === 'MATCH'),
  }
}

export function collectGroupMembers(
  group: Row,
  groups: Row[],
  nodeNames: string[],
  collectionNodeNames: Record<string, string[]> = {},
  resolveNestedGroupName: (group: Row) => string = item => String(item.name ?? ''),
): string[] {
  const parseJsonIds = (v: unknown): string[] => {
    if (typeof v !== 'string') return []
    try { const p = JSON.parse(v) as unknown; return Array.isArray(p) ? p.map(String) : [] } catch { return [] }
  }
  const groupIds = parseJsonIds(group.group_ids)
  const collectionIds = parseJsonIds(group.collection_ids)
  const builtins = parseJsonIds(group.builtins)
  const validNodeNames = new Set(nodeNames)
  const nested = groupIds
    .map(id => groups.find(item => String(item.id) === id))
    .filter((item): item is Row => Boolean(item))
    .map(resolveNestedGroupName)
  const scopedNodeNames = collectionIds
    .flatMap(id => collectionNodeNames[id] ?? [])
    .filter(name => validNodeNames.has(name))
  const nodeMembers = scopedNodeNames.length > 0
    ? scopedNodeNames
    : collectionIds.length === 0 && groupIds.length === 0 && builtins.length === 0
      ? nodeNames
      : []
  const members = [...builtins, ...nested, ...nodeMembers].filter(Boolean)
  return [...new Set(members.length > 0 ? members : ['DIRECT'])]
}
