import { URI_SCHEME_TO_PROTOCOL } from '@uni-conf/types'
import { resolveRuleSetRuleForTarget } from '@uni-conf/rule-set/rule-compatibility'
import type {
  AutoNodeGroupType,
  CompatibilityLevel,
  ExportFormat,
  NormalizedProxyConfig,
  ProxyProtocol,
  RemoteRuleSetSourceOverrideTarget,
  RuleSetFormat,
  RuleType,
  RoutingPolicyScenarioId,
  SourceFormat,
} from '@uni-conf/types'
import { readNodeNetworkOptions } from './node-network-options'
import { isPlainRecord } from './proxy-identity'

export { readNodeNetworkOptions, SINGBOX_NETWORK_PROTOCOLS } from './node-network-options'
export { isPlainRecord, proxyConnectionFingerprint, sanitizeExportLabel, stableJsonStringify } from './proxy-identity'
export type { ProxyConnectionIdentityInput } from './proxy-identity'

export interface CountryInfo {
  country: string
  countryCode: string
}

export interface TrafficMultiplierInfo {
  value: number
  label: string
  high: boolean
}

export const AUTO_NODE_GROUP_PREFIX = '[uni-conf:auto-node-group]'
export const DEFAULT_NODE_POOL_COLLECTION_ID = 'builtin-default-node-pool'
export const DEFAULT_NODE_POOL_PREFIX = '[uni-conf:default-node-pool]'
const SOURCE_NODE_GROUP_PREFIX = '[uni-conf:source-node-group]'
export const MAX_NODE_SEARCH_LENGTH = 200
export const MAX_NODE_BATCH_SELECTION = 500
export const MAX_RULE_BATCH_SELECTION = 500
export const MAX_SOURCE_CONTENT_BYTES = 4 * 1024 * 1024
export const MAX_BACKUP_JSON_BYTES = 48 * 1024 * 1024
export const MAX_BACKUP_FILE_BYTES = 25 * 1024 * 1024
export const DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES = 240

export const DEFAULT_HEALTH_CHECK = {
  testUrl: 'http://www.gstatic.com/generate_204',
  interval: 300,
  tolerance: 150,
  lazy: true,
} as const

export const AUTO_NODE_GROUP_TYPE_ORDER = ['select', 'url-test', 'fallback'] as const satisfies readonly AutoNodeGroupType[]

export const AUTO_NODE_TAG_GROUPS = [
  { key: 'streaming', label: 'Streaming / Unlock', name: 'Streaming Auto', tags: ['streaming', 'unlock'] },
  { key: 'native', label: 'Native / Residential', name: 'Native Auto', tags: ['residential', 'native-ip'] },
] as const

export interface AutoNodeGroupMarker {
  key: string
  scope: 'country' | 'tag'
  countryCode?: string
  tagKey?: string
  type: AutoNodeGroupType
}

export function isAutoNodeGroupType(value: string | undefined): value is AutoNodeGroupType {
  return AUTO_NODE_GROUP_TYPE_ORDER.includes(value as AutoNodeGroupType)
}

export function makeCountryAutoNodeGroupKey(countryCode: string, type: AutoNodeGroupType): string {
  return `country:${countryCode.trim().toUpperCase()}:${type}`
}

export function makeTagAutoNodeGroupKey(tagKey: string, type: AutoNodeGroupType): string {
  return `tag:${tagKey}:${type}`
}

export function makeCountryAutoNodeGroupMarker(countryCode: string, type: AutoNodeGroupType): { key: string; text: string } {
  const key = makeCountryAutoNodeGroupKey(countryCode, type)
  return { key, text: `${AUTO_NODE_GROUP_PREFIX} ${key}` }
}

export function makeTagAutoNodeGroupMarker(tagKey: string, type: AutoNodeGroupType): { key: string; text: string } {
  const key = makeTagAutoNodeGroupKey(tagKey, type)
  return { key, text: `${AUTO_NODE_GROUP_PREFIX} ${key}` }
}

export function parseAutoNodeGroupKey(key: string): AutoNodeGroupMarker | null {
  const parts = key.split(':')
  if (parts.length !== 3) return null
  const [scope, value, type] = parts
  if (!isAutoNodeGroupType(type) || !value) return null
  if (scope === 'country') {
    const countryCode = value.trim().toUpperCase()
    return { scope, countryCode, type, key: makeCountryAutoNodeGroupKey(countryCode, type) }
  }
  if (scope === 'tag') return { scope, tagKey: value, type, key: makeTagAutoNodeGroupKey(value, type) }
  return null
}

export function isCanonicalAutoNodeGroupKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const key = value.trim()
  const marker = parseAutoNodeGroupKey(key)
  if (!marker || marker.key !== key) return false
  return marker.scope === 'country'
    ? Boolean(marker.countryCode && /^[A-Z]{2}$/.test(marker.countryCode))
    : Boolean(marker.tagKey && /^[a-z0-9_-]+$/.test(marker.tagKey))
}

export function parseAutoNodeGroupMarker(notes?: string | null): AutoNodeGroupMarker | null {
  if (!notes?.startsWith(AUTO_NODE_GROUP_PREFIX)) return null
  return parseAutoNodeGroupKey(notes.slice(AUTO_NODE_GROUP_PREFIX.length).trim())
}

const DEFAULT_PROXY_PORTS: Partial<Record<ProxyProtocol, number>> = {
  anytls: 443, trojan: 443, vless: 443, hysteria: 443, hysteria2: 443,
  tuic: 443, naive: 443, https: 443, shadowtls: 443,
  http: 80, socks5: 1080, ssh: 22, wireguard: 51820,
}

export function decodeBase64Utf8(value: string): string {
  const binary = atob(value)
  try {
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
  } catch {
    return binary
  }
}

export function decodeBase64UrlUtf8(value: string): string {
  if (!value) return ''
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  return decodeBase64Utf8(normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '='))
}

export interface ProxyUrlParts {
  name: string
  server: string
  port: number
  params: URLSearchParams
  userinfo: string
  uriPath: string
}

export function parseProxyUrlParts(
  uri: string,
  scheme: string,
  protocol: ProxyProtocol,
  defaultName = '',
): ProxyUrlParts | null {
  try {
    const withoutScheme = uri.slice(scheme.length + 3)
    const hashIdx = withoutScheme.indexOf('#')
    const name = hashIdx >= 0 ? decodeURIComponent(withoutScheme.slice(hashIdx + 1)) : defaultName
    const beforeHash = hashIdx >= 0 ? withoutScheme.slice(0, hashIdx) : withoutScheme
    const qIdx = beforeHash.indexOf('?')
    const hostAndPath = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash
    const slashIdx = hostAndPath.indexOf('/')
    const hostPart = slashIdx >= 0 ? hostAndPath.slice(0, slashIdx) : hostAndPath
    const uriPath = slashIdx >= 0 ? hostAndPath.slice(slashIdx) : ''
    const params = new URLSearchParams(qIdx >= 0 ? beforeHash.slice(qIdx + 1) : '')

    const atIdx = hostPart.lastIndexOf('@')
    const userinfo = atIdx >= 0 ? hostPart.slice(0, atIdx) : ''
    const parsedHostPort = parseProxyHostPort(atIdx >= 0 ? hostPart.slice(atIdx + 1) : hostPart, protocol)
    return parsedHostPort ? { name, ...parsedHostPort, params, userinfo, uriPath } : null
  } catch {
    return null
  }
}

function parseProxyHostPort(hostPort: string, protocol: ProxyProtocol): { server: string; port: number } | null {
  let server: string
  let port = DEFAULT_PROXY_PORTS[protocol] ?? 0
  if (hostPort.startsWith('[')) {
    const closeBracket = hostPort.indexOf(']')
    if (closeBracket <= 0) return null
    server = hostPort.slice(1, closeBracket)
    if (hostPort.length > closeBracket + 1) port = parseInt(hostPort.slice(closeBracket + 2), 10)
  } else {
    const colonIdx = hostPort.lastIndexOf(':')
    server = colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort
    if (colonIdx >= 0) port = parseInt(hostPort.slice(colonIdx + 1), 10)
  }
  return server && Number.isFinite(port) && port > 0 ? { server, port } : null
}

const PROXY_LINK_URI_SCHEMES = Object.keys(URI_SCHEME_TO_PROTOCOL)
  .filter((scheme) => scheme !== 'http' && scheme !== 'https')
  .sort((a, b) => b.length - a.length || a.localeCompare(b))

export function getProxyLinkUriScheme(value: string): string | null {
  const trimmed = value.trimStart().toLowerCase()
  return PROXY_LINK_URI_SCHEMES.find((scheme) => trimmed.startsWith(`${scheme}://`)) ?? null
}

const IMPLICIT_TLS_PROTOCOLS = new Set<ProxyProtocol>([
  'https', 'hysteria', 'hysteria2', 'anytls', 'shadowtls', 'naive', 'trusttunnel', 'juicity',
])
const VALID_NETWORKS = new Set<NonNullable<NormalizedProxyConfig['network']>>(['tcp', 'ws', 'http', 'h2', 'grpc', 'quic'])
const PROXY_EXTRA_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['password', ['pass']],
  ['uuid', ['id']],
  ['sni', ['servername', 'host', 'peer']],
  ['skipCertVerify', ['skip-cert-verify', 'allowInsecure', 'insecure']],
  ['network', ['net', 'type']],
  ['wsPath', ['ws-path', 'path']],
  ['wsHeaders', ['ws-headers', 'headers']],
  ['alterId', ['aid']],
  ['cipher', ['scy']],
  ['clientFingerprint', ['client-fingerprint', 'fingerprint', 'fp']],
  ['privateKey', ['private-key']],
  ['publicKey', ['public-key', 'peer-public-key', 'pbk']],
  ['shortId', ['short-id', 'sid']],
  ['presharedKey', ['pre-shared-key']],
  ['obfsPassword', ['obfs-password']],
  ['congestionControl', ['congestion-controller', 'congestion_control']],
]

export function buildStructuredProxyConfig(
  protocol: ProxyProtocol,
  server: string,
  port: number,
  rawConfig: Record<string, unknown> = {},
): NormalizedProxyConfig {
  const extra = normalizeProxyExtra(rawConfig)
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
  const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'tls'
  return {
    protocol,
    server,
    port,
    password: protocol === 'hysteria' ? (str(extra.password) ?? str(extra.auth)) : str(extra.password),
    uuid: str(extra.uuid),
    tls: IMPLICIT_TLS_PROTOCOLS.has(protocol) || bool(extra.tls) || extra.security === 'tls' || extra.security === 'reality',
    sni: str(extra.sni),
    skipCertVerify: bool(extra.skipCertVerify),
    network: VALID_NETWORKS.has(extra.network as NonNullable<NormalizedProxyConfig['network']>)
      ? (extra.network as NormalizedProxyConfig['network'])
      : undefined,
    wsPath: str(extra.wsPath) ?? str(extra.path),
    wsHeaders: isPlainRecord(extra.wsHeaders)
      ? Object.fromEntries(Object.entries(extra.wsHeaders).filter(([, v]) => typeof v === 'string')) as Record<string, string>
      : undefined,
    extra,
  }
}

function normalizeProxyExtra(rawConfig: Record<string, unknown>): Record<string, unknown> {
  const extra = { ...rawConfig }
  for (const key of ['udp', 'blockQuic', 'udp-relay', 'udp_relay', 'block-quic', 'block_quic']) delete extra[key]
  Object.assign(extra, readNodeNetworkOptions(rawConfig))
  const isPresent = (v: unknown) => v !== undefined && v !== null && v !== ''
  for (const [targetKey, sourceKeys] of PROXY_EXTRA_ALIASES) {
    if (isPresent(extra[targetKey])) continue
    const found = sourceKeys.map((k) => rawConfig[k]).find(isPresent)
    if (found !== undefined) extra[targetKey] = found
  }
  return extra
}

export const SOURCE_FORMATS = [
  'auto', 'clash', 'mihomo', 'singbox', 'base64', 'surge', 'loon', 'quantumultx', 'shadowrocket', 'raw',
] as const satisfies readonly SourceFormat[]

export interface SourceNodeGroupMarker {
  sourceId: string
  groupName: string
}

export function makeSourceNodeGroupKey(sourceId: string, groupName: string): string {
  return `${sourceId}:${encodeURIComponent(groupName)}`
}

export function makeSourceNodeGroupMarker(sourceId: string, groupName: string): string {
  return `${SOURCE_NODE_GROUP_PREFIX} ${makeSourceNodeGroupKey(sourceId, groupName)}`
}

export function extractSourceNodeGroupMarkerKey(notes?: string | null): string | null {
  if (!notes?.startsWith(SOURCE_NODE_GROUP_PREFIX)) return null
  return notes.slice(SOURCE_NODE_GROUP_PREFIX.length).trim() || null
}

export function parseSourceNodeGroupKey(key: string): SourceNodeGroupMarker | null {
  const separatorIndex = key.indexOf(':')
  if (separatorIndex <= 0 || separatorIndex === key.length - 1) return null
  const sourceId = key.slice(0, separatorIndex).trim()
  const encodedGroupName = key.slice(separatorIndex + 1).trim()
  if (!sourceId || !encodedGroupName) return null
  try {
    const groupName = decodeURIComponent(encodedGroupName)
    return groupName ? { sourceId, groupName } : null
  } catch {
    return null
  }
}

export const GLOBAL_NODE_OUTLET_GROUP_IDS = [
  'builtin-all-nodes', 'builtin-node-select', 'builtin-auto-select', 'builtin-fallback-select',
] as const
export const RULE_TARGET_FOUNDATION_GROUP_IDS = ['builtin-proxy', 'builtin-direct', 'builtin-reject'] as const
export const DEFAULT_RULE_TARGET_GROUP_ID = RULE_TARGET_FOUNDATION_GROUP_IDS[0]
const FOUNDATION_POLICY_GROUP_IDS = [...RULE_TARGET_FOUNDATION_GROUP_IDS, ...GLOBAL_NODE_OUTLET_GROUP_IDS] as const

export function isWorkspaceEntityId(id: string, baseId: string): boolean {
  return id === baseId || id.endsWith(`:${baseId}`)
}

export function isFoundationPolicyGroupId(id: string): boolean {
  return FOUNDATION_POLICY_GROUP_IDS.some((baseId) => isWorkspaceEntityId(id, baseId))
}

export function isRuleTargetGroup(group: { id: string; collectionIds?: readonly string[] | null }): boolean {
  return !GLOBAL_NODE_OUTLET_GROUP_IDS.some((baseId) => isWorkspaceEntityId(group.id, baseId))
    && (group.collectionIds?.length ?? 0) === 0
}

export type RuleCompatibilityType = RuleType
export type RuleCompatibilityLevel = CompatibilityLevel

export const FULL_CONFIG_EXPORT_FORMATS = [
  'mihomo', 'singbox', 'loon', 'surge', 'shadowrocket', 'quantumultx', 'stash', 'egern',
] as const satisfies readonly RemoteRuleSetSourceOverrideTarget[]
export const NODE_SUBSCRIPTION_EXPORT_FORMATS = ['nodes_base64', 'nodes_raw'] as const satisfies readonly ExportFormat[]
export const EXPORT_SUBSCRIPTION_FORMATS = [
  ...FULL_CONFIG_EXPORT_FORMATS, ...NODE_SUBSCRIPTION_EXPORT_FORMATS,
] as const satisfies readonly ExportFormat[]
export const RULE_SET_FORMATS = [
  ...FULL_CONFIG_EXPORT_FORMATS, 'clash', 'mrs', 'text',
] as const satisfies readonly RuleSetFormat[]

const EXPORT_SUBSCRIPTION_FORMAT_SET: ReadonlySet<string> = new Set(EXPORT_SUBSCRIPTION_FORMATS)
const FULL_CONFIG_EXPORT_FORMAT_SET: ReadonlySet<string> = new Set(FULL_CONFIG_EXPORT_FORMATS)
const RULE_SET_FORMAT_SET: ReadonlySet<string> = new Set(RULE_SET_FORMATS)

export function isExportFormat(value: unknown): value is ExportFormat {
  return typeof value === 'string' && EXPORT_SUBSCRIPTION_FORMAT_SET.has(value)
}
export function isFullConfigExportFormat(value: unknown): value is RemoteRuleSetSourceOverrideTarget {
  return typeof value === 'string' && FULL_CONFIG_EXPORT_FORMAT_SET.has(value)
}
export function isRuleSetFormat(value: unknown): value is RuleSetFormat {
  return typeof value === 'string' && RULE_SET_FORMAT_SET.has(value)
}

export interface ParsedSingboxWireGuardEndpoint {
  name: string
  server: string
  port: number
  rawConfig: Record<string, unknown>
  parsedConfig: NormalizedProxyConfig
}

export function parseSingboxWireGuardEndpoint(value: unknown): ParsedSingboxWireGuardEndpoint | null {
  if (!isPlainRecord(value) || value.type !== 'wireguard' || !Array.isArray(value.peers) || value.peers.length === 0) {
    return null
  }
  const peer = value.peers[0]
  if (!isPlainRecord(peer)) return null
  const server = typeof peer.address === 'string' ? peer.address.trim() : ''
  const port = typeof peer.port === 'number' && Number.isInteger(peer.port) ? peer.port : 0
  if (!server || port <= 0 || port > 65535) return null
  const name = typeof value.tag === 'string' && value.tag.trim() ? value.tag.trim() : 'WireGuard'
  return {
    name,
    server,
    port,
    rawConfig: value,
    parsedConfig: {
      protocol: 'wireguard',
      server,
      port,
      extra: {
        privateKey: value.private_key,
        publicKey: peer.public_key,
        presharedKey: peer.pre_shared_key,
        address: value.address,
        allowedIPs: peer.allowed_ips,
        reserved: peer.reserved,
      },
    },
  }
}

export const EXPORT_FORMAT_FILENAMES: Record<ExportFormat, string> = {
  mihomo: 'mihomo.yaml', singbox: 'singbox.json', loon: 'loon.conf', surge: 'surge.conf',
  shadowrocket: 'shadowrocket.conf', quantumultx: 'quantumultx.conf', stash: 'stash.yaml',
  egern: 'egern.yaml', nodes_base64: 'nodes.txt', nodes_raw: 'nodes-raw.txt',
}

const EXPORT_FORMAT_BY_FILENAME = Object.fromEntries(
  Object.entries(EXPORT_FORMAT_FILENAMES).map(([format, filename]) => [filename, format]),
) as Record<string, ExportFormat>

export function getExportSubscriptionFilename(format: ExportFormat): string {
  return EXPORT_FORMAT_FILENAMES[format]
}
export function getExportFormatFromSubscriptionFilename(filename: string): ExportFormat | null {
  return EXPORT_FORMAT_BY_FILENAME[filename] ?? null
}

function compat(
  overrides: Partial<Record<RemoteRuleSetSourceOverrideTarget, RuleCompatibilityLevel>> = {},
  base: RuleCompatibilityLevel = 'full',
): Record<RemoteRuleSetSourceOverrideTarget, RuleCompatibilityLevel> {
  return Object.fromEntries(
    FULL_CONFIG_EXPORT_FORMATS.map((format) => [format, overrides[format] ?? base]),
  ) as Record<RemoteRuleSetSourceOverrideTarget, RuleCompatibilityLevel>
}

const ALL_FULL = compat()
export const RULE_COMPATIBILITY: Record<RuleCompatibilityType, Partial<Record<ExportFormat, RuleCompatibilityLevel>>> = {
  DOMAIN: ALL_FULL,
  'DOMAIN-SUFFIX': ALL_FULL,
  'DOMAIN-KEYWORD': ALL_FULL,
  'DOMAIN-REGEX': compat({ loon: 'unsupported', surge: 'partial', shadowrocket: 'partial', quantumultx: 'unsupported' }),
  'IP-CIDR': ALL_FULL,
  'IP-CIDR6': ALL_FULL,
  'IP-ASN': compat({ singbox: 'unsupported', shadowrocket: 'partial', quantumultx: 'unsupported' }),
  GEOIP: ALL_FULL,
  GEOSITE: compat({ mihomo: 'full', singbox: 'full', stash: 'full' }, 'unsupported'),
  'PROCESS-NAME': compat({ mihomo: 'full', singbox: 'full', loon: 'partial', surge: 'full', stash: 'full' }, 'unsupported'),
  'PROCESS-PATH': compat({ mihomo: 'full', singbox: 'full', surge: 'full', stash: 'partial' }, 'unsupported'),
  PORT: compat({ quantumultx: 'unsupported' }),
  'SRC-PORT': compat({ shadowrocket: 'unsupported', quantumultx: 'unsupported', egern: 'unsupported' }),
  'SRC-IP-CIDR': compat({ mihomo: 'full', singbox: 'full', surge: 'full', stash: 'full' }, 'unsupported'),
  PROTOCOL: compat({ mihomo: 'partial', singbox: 'partial', loon: 'partial', surge: 'full', stash: 'partial', egern: 'full' }, 'unsupported'),
  NETWORK: compat({ loon: 'partial', surge: 'partial', shadowrocket: 'unsupported', quantumultx: 'unsupported' }),
  'IN-TYPE': compat({ mihomo: 'full' }, 'unsupported'),
  'RULE-SET': compat({ loon: 'unsupported', shadowrocket: 'partial', quantumultx: 'unsupported' }),
  SCRIPT: compat({ mihomo: 'partial', loon: 'partial', stash: 'partial' }, 'unsupported'),
  MATCH: ALL_FULL,
}

export function getRuleCompatibilityLevel(ruleType: RuleCompatibilityType, format: ExportFormat): RuleCompatibilityLevel {
  return RULE_COMPATIBILITY[ruleType]?.[format] ?? 'unsupported'
}

export type RuleExportCompatibilityReason =
  'protocol-to-network' | 'network-to-protocol' | 'target-rule-spelling' | 'unsupported-rule-value'

export interface RuleExportResolution {
  level: RuleCompatibilityLevel
  type: string
  payload: string
  reason?: RuleExportCompatibilityReason
}

const RULE_SPELLING_OVERRIDES: Partial<Record<ExportFormat, Partial<Record<RuleType, string>>>> = {
  mihomo: { PORT: 'DST-PORT' },
  stash: { PORT: 'DST-PORT' },
  shadowrocket: { PORT: 'DST-PORT' },
  surge: { PORT: 'DEST-PORT', 'SRC-IP-CIDR': 'SRC-IP' },
  loon: { PORT: 'DEST-PORT', 'IP-ASN': 'IPASN' },
  quantumultx: { DOMAIN: 'HOST', 'DOMAIN-SUFFIX': 'HOST-SUFFIX', 'DOMAIN-KEYWORD': 'HOST-KEYWORD', 'IP-CIDR6': 'IP6-CIDR', MATCH: 'FINAL' },
}

export function resolveRuleForExport(type: RuleType, payload: string, format: ExportFormat): RuleExportResolution {
  if ((type === 'NETWORK' || type === 'PROTOCOL') && isFullConfigExportFormat(format)) {
    return resolveRuleSetRuleForTarget(type, payload, format)
  }
  const targetType = RULE_SPELLING_OVERRIDES[format]?.[type]
  if (targetType) return { level: 'convert', type: targetType, payload, reason: 'target-rule-spelling' }
  return { level: getRuleCompatibilityLevel(type, format), type, payload }
}

export function getRuleCompatibilityForPayload(
  type: RuleType,
  payload: string,
): Array<{ client: ExportFormat; level: RuleCompatibilityLevel }> {
  return EXPORT_SUBSCRIPTION_FORMATS.map((format) => ({ client: format, level: resolveRuleForExport(type, payload, format).level }))
}

export type RuleNoResolveHandling = 'native' | 'implicit' | 'omit'

export function getRuleNoResolveHandling(type: RuleType, format: ExportFormat): RuleNoResolveHandling {
  if (type !== 'IP-CIDR' && type !== 'IP-CIDR6' && type !== 'IP-ASN' && type !== 'GEOIP') return 'omit'
  if (format === 'singbox') return type === 'IP-ASN' ? 'omit' : 'implicit'
  if (format === 'nodes_base64' || format === 'nodes_raw' || format === 'quantumultx') return 'omit'
  return 'native'
}

export type RulePayloadValidationCode =
  | 'required' | 'invalid-domain-regex' | 'invalid-ipv4-cidr' | 'invalid-ipv6-cidr'
  | 'invalid-ip-cidr' | 'invalid-port' | 'invalid-asn' | 'invalid-network' | 'invalid-token'

export type RulePayloadValidationResult =
  { valid: true; payload: string } | { valid: false; code: RulePayloadValidationCode; message: string }

export type RulePortPayload = { kind: 'single'; port: number } | { kind: 'range'; range: string }

const invalidPayload = (code: RulePayloadValidationCode, message: string): RulePayloadValidationResult => ({ valid: false, code, message })

export function validateAndNormalizeRulePayload(type: RuleType, value: unknown): RulePayloadValidationResult {
  if (type === 'MATCH') return { valid: true, payload: '' }
  const payload = typeof value === 'string' ? value.trim() : ''
  if (!payload) return invalidPayload('required', 'payload is required unless type is MATCH')

  if (type === 'DOMAIN-REGEX') {
    try { new RegExp(payload) } catch { return invalidPayload('invalid-domain-regex', 'payload must be a valid domain regular expression') }
  }
  if (type === 'IP-CIDR' && !isIpv4Cidr(payload)) return invalidPayload('invalid-ipv4-cidr', 'payload must be a valid IPv4 CIDR')
  if (type === 'IP-CIDR6' && !isIpv6Cidr(payload)) return invalidPayload('invalid-ipv6-cidr', 'payload must be a valid IPv6 CIDR')
  if (type === 'SRC-IP-CIDR' && !isIpv4Cidr(payload) && !isIpv6Cidr(payload)) {
    return invalidPayload('invalid-ip-cidr', 'payload must be a valid IPv4 or IPv6 CIDR')
  }
  if (type === 'PORT' || type === 'SRC-PORT') {
    const parsed = parseRulePortPayload(payload)
    if (!parsed) return invalidPayload('invalid-port', 'payload must be a port from 1 to 65535 or an ascending range such as 8000-9000')
    return { valid: true, payload: parsed.kind === 'single' ? String(parsed.port) : parsed.range.replace(':', '-') }
  }
  if (type === 'IP-ASN') {
    const match = /^(?:AS)?(\d+)$/i.exec(payload)
    const asn = match ? Number(match[1]) : Number.NaN
    if (!Number.isSafeInteger(asn) || asn < 1 || asn > 4_294_967_295) {
      return invalidPayload('invalid-asn', 'payload must be an ASN from 1 to 4294967295')
    }
    return { valid: true, payload: String(asn) }
  }
  if (type === 'NETWORK') {
    const network = payload.toLowerCase()
    return ['tcp', 'udp', 'icmp'].includes(network)
      ? { valid: true, payload: network }
      : invalidPayload('invalid-network', 'payload must be tcp, udp, or icmp')
  }
  if ((type === 'PROTOCOL' || type === 'IN-TYPE') && !/^[a-z0-9][a-z0-9_-]*$/i.test(payload)) {
    return invalidPayload('invalid-token', 'payload must contain only letters, numbers, underscores, or hyphens')
  }
  return { valid: true, payload: type === 'PROTOCOL' || type === 'IN-TYPE' ? payload.toLowerCase() : payload }
}

export function parseRulePortPayload(value: string): RulePortPayload | null {
  const payload = value.trim()
  const isValidPort = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535
  if (/^\d+$/.test(payload)) {
    const port = Number(payload)
    return isValidPort(port) ? { kind: 'single', port } : null
  }
  const range = /^(\d+)\s*[-:]\s*(\d+)$/.exec(payload)
  if (!range) return null
  const start = Number(range[1])
  const end = Number(range[2])
  return isValidPort(start) && isValidPort(end) && start <= end ? { kind: 'range', range: `${start}:${end}` } : null
}

function isIpv4Address(value: string): boolean {
  const octets = value.split('.')
  return octets.length === 4 && octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)
}

function isIpv4Cidr(value: string): boolean {
  const match = /^([^/]+)\/(\d+)$/.exec(value)
  const prefix = match ? Number(match[2]) : -1
  return Boolean(match) && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32 && isIpv4Address(match![1]!)
}

function isIpv6Cidr(value: string): boolean {
  const match = /^([^/]+)\/(\d+)$/.exec(value)
  const prefix = match ? Number(match[2]) : -1
  if (!match || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) return false
  const address = match[1]!
  if (!address || address.includes('%') || (address.match(/::/g)?.length ?? 0) > 1) return false
  const parts = address.split(':').filter(Boolean)
  let units = 0
  for (const [index, part] of parts.entries()) {
    if (/^[0-9a-f]{1,4}$/i.test(part)) units += 1
    else if (index === parts.length - 1 && isIpv4Address(part)) units += 2
    else return false
  }
  return address.includes('::') ? units < 8 : units === 8
}

export type DnsEngine = 'enhanced-mode' | 'dns-server-graph' | 'native-fake-ip' | 'none'
const MAX_DNS_REAL_IP_DOMAINS = 256

export function normalizeDnsRealIpDomain(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase().replace(/^\+\./, '*.')
  if (!normalized || normalized.length > 253) return undefined
  const labelRe = /^(?:\*|[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)$/i
  return normalized.split('.').every((label) => label.length > 0 && label.length <= 63 && labelRe.test(label))
    ? normalized
    : undefined
}

export function normalizeDnsRealIpDomainList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_DNS_REAL_IP_DOMAINS) return undefined
  const normalized = value.map(normalizeDnsRealIpDomain)
  return normalized.some((domain) => domain === undefined) ? undefined : [...new Set(normalized as string[])]
}

export interface ExportDnsCapabilities {
  engine: DnsEngine
}

export interface ExportClientCapabilities {
  outputKind: 'full-config' | 'node-subscription'
  nodeProtocols: readonly ProxyProtocol[]
  ruleSetFormats: readonly RuleSetFormat[]
  dns: ExportDnsCapabilities
}

const EXPORT_CAPABILITY_PROFILE_ID = 'uni-conf-exporter'
export const EXPORT_CAPABILITY_PROFILE_REVISION = 25

const fullCap = (
  nodeProtocols: readonly ProxyProtocol[],
  ruleSetFormats: readonly RuleSetFormat[],
  engine: DnsEngine = 'native-fake-ip',
): ExportClientCapabilities => ({ outputKind: 'full-config', nodeProtocols, ruleSetFormats, dns: { engine } })

const NODE_SUB_CAP: ExportClientCapabilities = {
  outputKind: 'node-subscription',
  nodeProtocols: ['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'shadowtls', 'ssh', 'socks5', 'http', 'https', 'wireguard'],
  ruleSetFormats: [],
  dns: { engine: 'none' },
}

const EXPORT_CLIENT_CAPABILITIES: Record<ExportFormat, ExportClientCapabilities> = {
  mihomo: fullCap(
    ['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'socks5', 'http', 'https', 'wireguard', 'ssh', 'snell', 'mieru', 'sudoku', 'trusttunnel', 'masque'],
    ['mihomo', 'mrs', 'clash', 'stash', 'text'],
    'enhanced-mode',
  ),
  singbox: fullCap(
    ['ss', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'shadowtls', 'ssh', 'socks5', 'http', 'https', 'wireguard'],
    ['singbox'],
    'dns-server-graph',
  ),
  loon: fullCap(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria2', 'anytls', 'socks5', 'http', 'https', 'wireguard'], ['loon', 'surge', 'shadowrocket', 'text']),
  surge: fullCap(['ss', 'vmess', 'trojan', 'hysteria2', 'anytls', 'socks5', 'http', 'https', 'wireguard', 'ssh', 'snell', 'trusttunnel'], ['surge', 'text']),
  shadowrocket: fullCap(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'socks5', 'http', 'https', 'wireguard', 'ssh', 'snell', 'mieru', 'juicity'], ['shadowrocket', 'surge', 'text']),
  quantumultx: fullCap(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'anytls', 'socks5', 'http', 'https'], ['quantumultx', 'text']),
  stash: fullCap(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'socks5', 'http', 'https', 'wireguard', 'ssh', 'snell', 'trusttunnel', 'juicity'], ['stash', 'mihomo', 'clash', 'text']),
  egern: fullCap(['ss', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'anytls', 'socks5', 'http', 'https', 'ssh', 'wireguard', 'snell'], ['egern', 'surge', 'text']),
  nodes_base64: NODE_SUB_CAP,
  nodes_raw: NODE_SUB_CAP,
}

export function getExportClientCapabilities(format: ExportFormat): ExportClientCapabilities {
  return EXPORT_CLIENT_CAPABILITIES[format]
}
export function getExportCapabilityProfile(format: ExportFormat): { id: typeof EXPORT_CAPABILITY_PROFILE_ID; revision: number; format: ExportFormat } {
  return { id: EXPORT_CAPABILITY_PROFILE_ID, revision: EXPORT_CAPABILITY_PROFILE_REVISION, format }
}
export function serializeExportCapabilityProfile(format: ExportFormat): string {
  return `${EXPORT_CAPABILITY_PROFILE_ID}/${format}@${EXPORT_CAPABILITY_PROFILE_REVISION}`
}
export function isNodeProtocolSupportedByExport(protocol: string, format: ExportFormat): protocol is ProxyProtocol {
  return (EXPORT_CLIENT_CAPABILITIES[format].nodeProtocols as readonly string[]).includes(protocol)
}
export function isLoonTransportSupported(network: unknown): boolean {
  return ['tcp', 'ws', 'http'].includes(String(network ?? 'tcp'))
}
export function isEgernTransportSupported(protocol: string, network: unknown): boolean {
  const transport = String(network ?? 'tcp')
  if (protocol === 'vmess' || protocol === 'vless') return ['tcp', 'ws', 'http', 'h2', 'grpc'].includes(transport)
  if (protocol === 'trojan') return transport === 'tcp' || transport === 'ws'
  return true
}
export function getCompatibleRuleSetFormats(format: ExportFormat): RuleSetFormat[] {
  return [...EXPORT_CLIENT_CAPABILITIES[format].ruleSetFormats]
}
export function isRuleSetFormatCompatible(exportFormat: ExportFormat, ruleSetFormat: string): boolean {
  return (EXPORT_CLIENT_CAPABILITIES[exportFormat].ruleSetFormats as readonly string[]).includes(ruleSetFormat)
}

const PARSEABLE_TEXT_RULE_SET_FORMATS = new Set([
  'mihomo', 'mrs', 'clash', 'stash', 'surge', 'loon', 'shadowrocket', 'quantumultx', 'text', 'egern',
])
const CONVERTIBLE_CLIENT_TARGETS = new Set(['surge', 'loon', 'shadowrocket', 'quantumultx', 'egern'])

export function getRuleSetConversionTargetFormat(
  sourceFormat: string,
  exportFormat: ExportFormat,
): 'mihomo' | 'singbox' | 'surge' | 'loon' | 'shadowrocket' | 'quantumultx' | 'egern' | null {
  if (exportFormat === 'singbox' && PARSEABLE_TEXT_RULE_SET_FORMATS.has(sourceFormat)) return 'singbox'
  if ((exportFormat === 'mihomo' || exportFormat === 'stash') && ['mrs', 'singbox', 'egern'].includes(sourceFormat)) return 'mihomo'
  if (
    CONVERTIBLE_CLIENT_TARGETS.has(exportFormat)
    && !isRuleSetFormatCompatible(exportFormat, sourceFormat)
    && (PARSEABLE_TEXT_RULE_SET_FORMATS.has(sourceFormat) || sourceFormat === 'singbox')
  ) {
    return exportFormat as 'surge' | 'loon' | 'shadowrocket' | 'quantumultx' | 'egern'
  }
  return null
}

export interface RemoteRuleSetLike {
  url: string
  format: string
  presetSource?: string | null
  presetId?: string | null
  sourceOverrides?: Partial<Record<Exclude<ExportFormat, 'nodes_base64' | 'nodes_raw'>, string>> | null
}

export function isRemoteRuleSetCompatible(
  exportFormat: ExportFormat,
  ruleSet: Pick<RemoteRuleSetLike, 'format' | 'presetSource' | 'presetId' | 'sourceOverrides'>,
): boolean {
  if (resolveRemoteRuleSetSourceOverride(ruleSet, exportFormat)) return true
  const resolved = resolveRemoteRuleSetForExport({ ...ruleSet, url: '' }, exportFormat)
  if (!resolved) return false
  return isRuleSetFormatCompatible(exportFormat, resolved.format) || getRuleSetConversionTargetFormat(resolved.format, exportFormat) !== null
}

export function resolveRemoteRuleSetForExport(
  ruleSet: RemoteRuleSetLike,
  exportFormat: ExportFormat,
): { url: string; format: RuleSetFormat } | null {
  const override = resolveRemoteRuleSetSourceOverride(ruleSet, exportFormat)
  if (override) return override
  if (ruleSet.presetSource === 'quixotic' && ruleSet.presetId) {
    if (!(exportFormat in QUIXOTIC_FORMAT_PATHS)) return null
    const resolved = resolveQuixoticRuleSetForExport(ruleSet.presetId, exportFormat)
    return { url: resolved.url, format: resolved.format as RuleSetFormat }
  }
  return { url: ruleSet.url, format: ruleSet.format as RuleSetFormat }
}

function resolveRemoteRuleSetSourceOverride(
  ruleSet: Pick<RemoteRuleSetLike, 'sourceOverrides'>,
  exportFormat: ExportFormat,
): { url: string; format: RuleSetFormat } | null {
  if (exportFormat === 'nodes_base64' || exportFormat === 'nodes_raw') return null
  const url = ruleSet.sourceOverrides?.[exportFormat]
  return typeof url === 'string' && url ? { url, format: exportFormat as RuleSetFormat } : null
}

const SUBSCRIPTION_INFO_NODE_PATTERNS: RegExp[] = [
  /官网|官方网站|官方地址|用户中心|客户中心|订阅|更新订阅|订阅地址/,
  /剩余.*流量|流量.*剩余|已用.*流量|流量.*用量|总.*流量|流量.*总量|流量[:：]/,
  /套餐|到期|过期|有效期|重置/,
  /\b(expire|expired|expires|expiry|traffic|remaining|used|total|reset|subscription|sub|package|plan|quota)\b/i,
  /\b(user\s*center|account\s*center|official\s*site|renew)\b/i,
  /倍率.*(说明|规则|提示)|倍数.*(说明|规则|提示)|高倍率.*(说明|规则|提示)/,
  /客服|联系方式|联系邮箱|客服邮箱|(?:^|\b)e-?mail(?:$|\b)/i,
  /^支持\s*(?:AI|流媒体|地区|解锁)\s*[:：]/i,
]

export function isSubscriptionInfoNodeName(name: string): boolean {
  const normalized = name.trim()
  return Boolean(normalized) && SUBSCRIPTION_INFO_NODE_PATTERNS.some((pattern) => pattern.test(normalized))
}

export const COUNTRY_FLAG_MAP: Array<[string, string, string]> = [
  ['🇭🇰', 'Hong Kong', 'HK'], ['🇯🇵', 'Japan', 'JP'], ['🇺🇸', 'United States', 'US'], ['🇸🇬', 'Singapore', 'SG'],
  ['🇹🇼', 'Taiwan', 'TW'], ['🇰🇷', 'Korea', 'KR'], ['🇬🇧', 'United Kingdom', 'GB'], ['🇩🇪', 'Germany', 'DE'],
  ['🇫🇷', 'France', 'FR'], ['🇳🇱', 'Netherlands', 'NL'], ['🇦🇺', 'Australia', 'AU'], ['🇨🇦', 'Canada', 'CA'],
  ['🇮🇳', 'India', 'IN'], ['🇧🇷', 'Brazil', 'BR'], ['🇷🇺', 'Russia', 'RU'], ['🇹🇷', 'Turkey', 'TR'],
  ['🇦🇷', 'Argentina', 'AR'], ['🇲🇾', 'Malaysia', 'MY'], ['🇹🇭', 'Thailand', 'TH'], ['🇻🇳', 'Vietnam', 'VN'],
  ['🇮🇩', 'Indonesia', 'ID'], ['🇵🇭', 'Philippines', 'PH'], ['🇿🇦', 'South Africa', 'ZA'], ['🇮🇱', 'Israel', 'IL'],
  ['🇸🇦', 'Saudi Arabia', 'SA'], ['🇦🇪', 'United Arab Emirates', 'AE'], ['🇮🇷', 'Iran', 'IR'], ['🇵🇱', 'Poland', 'PL'],
  ['🇮🇹', 'Italy', 'IT'], ['🇪🇸', 'Spain', 'ES'], ['🇵🇹', 'Portugal', 'PT'], ['🇨🇿', 'Czech Republic', 'CZ'],
  ['🇸🇪', 'Sweden', 'SE'], ['🇳🇴', 'Norway', 'NO'], ['🇩🇰', 'Denmark', 'DK'], ['🇫🇮', 'Finland', 'FI'],
  ['🇨🇭', 'Switzerland', 'CH'], ['🇦🇹', 'Austria', 'AT'], ['🇧🇪', 'Belgium', 'BE'],
]

const COUNTRY_KEYWORD_MAP: Array<[RegExp, string, string]> = [
  [/\b(hong\s*kong|hongkong)\b|香港|港(?!口)/i, 'Hong Kong', 'HK'],
  [/\b(japan|tokyo|osaka)\b|日本|东京|大阪/i, 'Japan', 'JP'],
  [/\b(usa|united\s+states|america|los\s+angeles|san\s+jose)\b|美国|洛杉矶|圣何塞/i, 'United States', 'US'],
  [/\b(singapore)\b|新加坡|狮城/i, 'Singapore', 'SG'],
  [/\b(taiwan|taipei)\b|台湾|台北/i, 'Taiwan', 'TW'],
  [/\b(korea|seoul)\b|韩国|首尔/i, 'Korea', 'KR'],
  [/\b(uk|gb|britain|england|london)\b|英国|伦敦/i, 'United Kingdom', 'GB'],
  [/\b(germany|german|frankfurt)\b|德国|法兰克福/i, 'Germany', 'DE'],
  [/\b(france|paris)\b|法国|巴黎/i, 'France', 'FR'],
  [/\b(netherlands|dutch|amsterdam)\b|荷兰|阿姆斯特丹/i, 'Netherlands', 'NL'],
  [/\b(australia|sydney|melbourne)\b|澳大利亚|澳洲|悉尼|墨尔本/i, 'Australia', 'AU'],
  [/\b(canada|toronto|vancouver)\b|加拿大|多伦多|温哥华/i, 'Canada', 'CA'],
]

const STANDARD_COUNTRY_NAME_MAP: Record<string, string> = {
  HK: '香港', JP: '日本', US: '美国', SG: '新加坡', TW: '台湾', KR: '韩国',
  GB: '英国', DE: '德国', FR: '法国', NL: '荷兰', AU: '澳大利亚', CA: '加拿大',
}

const COUNTRY_NAME_PATTERNS = COUNTRY_FLAG_MAP.map(([, country, code]) => ({
  code,
  country,
  pattern: new RegExp(`\\b${country.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
  hostCodePattern: new RegExp(`(?:^|[.-])${code}(?=$|[.-])`, 'i'),
  nameCodePattern: new RegExp(`(?:^|[^A-Za-z0-9])${code}(?=$|[^A-Za-z0-9])`),
}))

export function detectCountry(name: string, options: { source?: 'name' | 'hostname' } = {}): CountryInfo | null {
  for (const [flag, country, code] of COUNTRY_FLAG_MAP) {
    if (name.includes(flag)) return { country, countryCode: code }
  }
  for (const [pattern, country, code] of COUNTRY_KEYWORD_MAP) {
    if (pattern.test(name)) return { country, countryCode: code }
  }
  for (const item of COUNTRY_NAME_PATTERNS) {
    if (item.pattern.test(name) || (options.source === 'hostname' ? item.hostCodePattern : item.nameCodePattern).test(name)) {
      return { country: item.country, countryCode: item.code }
    }
  }
  // Treat punctuation-separated labels as codes, not words in ordinary prose.
  if (options.source !== 'hostname') {
    const codes = new Set(
      name.split(/[-_.|｜/()[\]{}【】]+/).map((part) => part.trim().match(/^([a-z]{2})(?:\s*\d+)?$/i)?.[1]?.toUpperCase()),
    )
    const matches = COUNTRY_FLAG_MAP.filter(([, , code]) => codes.has(code))
    if (matches.length === 1) return { country: matches[0]![1], countryCode: matches[0]![2] }
  }
  return null
}

export function standardizeCountryName(name: string): string {
  let result = name
  for (const [pattern, country, code] of COUNTRY_KEYWORD_MAP) {
    const flag = countryCodeToFlag(code)
    pattern.lastIndex = 0
    if (!pattern.test(result) && !(flag && result.includes(flag))) continue
    if (flag) result = result.split(flag).join(' ')
    result = result
      .replace(new RegExp(`(?:^|[^A-Za-z0-9])${code}(?=$|[^A-Za-z0-9])`, 'g'), ' ')
      .replace(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`), ' ')
    result = `${STANDARD_COUNTRY_NAME_MAP[code] ?? country} ${result}`
  }
  return result.replace(/\s+/g, ' ').trim()
}

export function countryCodeToFlag(countryCode: string): string | undefined {
  const normalizedCode = countryCode.trim().toUpperCase()
  return COUNTRY_FLAG_MAP.find(([, , code]) => code === normalizedCode)?.[0]
}

const MULTIPLIER_PATTERNS = [
  /(?:^|[\s|｜_\-[（([])(\d+(?:\.\d+)?)\s*[xX倍](?=$|[\s|｜_\-)）\]])/,
  /(?:^|[\s|｜_\-[（([])[xX]\s*(\d+(?:\.\d+)?)(?=$|[\s|｜_\-)）\]])/,
  /倍率\s*[:：]?\s*(\d+(?:\.\d+)?)/,
]

export function detectTrafficMultiplier(name: string): TrafficMultiplierInfo | null {
  const normalized = name.trim()
  if (!normalized) return null
  for (const pattern of MULTIPLIER_PATTERNS) {
    const rawValue = normalized.match(pattern)?.[1]
    if (!rawValue) continue
    const value = Number(rawValue)
    if (!Number.isFinite(value) || value <= 0) continue
    const label = Number.isInteger(value) ? String(value) : String(value).replace(/0+$/, '').replace(/\.$/, '')
    return { value, label: `${label}x`, high: value > 1 }
  }
  return null
}

const NODE_TAG_RULES: ReadonlyArray<readonly [string, readonly RegExp[]]> = [
  ['streaming', [/流媒体|媒体|影音|奈飞|网飞|迪士尼|油管|动画|动漫|直播/, /\b(stream|streaming|media|netflix|nf|disney|disney\+|youtube|yt|hulu|hbo|max|dazn|abema|bahamut|spotify|twitch)\b/i]],
  ['unlock', [/解锁|解除|原生解锁|流媒解锁/, /\b(unlock|unlocked|unblocking)\b/i]],
  ['residential', [/家宽|家庭宽带|住宅|住宅宽带|民宽/, /\b(residential|home\s*broadband|home\s*isp|home\s*ip|isp)\b/i]],
  ['native-ip', [/原生|原生\s*ip|本土|本地/, /\b(native|native\s*ip|local\s*ip)\b/i]],
]

export function buildNodeRecognitionTags(name: string): string[] {
  const tags = new Set<string>()
  const multiplier = detectTrafficMultiplier(name)
  if (multiplier) {
    tags.add(`multiplier:${multiplier.label}`)
    if (multiplier.high) tags.add('high-multiplier')
  }
  const normalized = name.toLowerCase()
  for (const [tag, patterns] of NODE_TAG_RULES) {
    if (patterns.some((pattern) => pattern.test(normalized))) tags.add(tag)
  }
  return [...tags]
}

const QUIXOTIC_RAW_BASE = 'https://raw.githubusercontent.com/QuixoticHeart/rule-set/refs/heads/ruleset'
const QUIXOTIC_FORMAT_PATHS: Record<string, { path: string; extension: string }> = {
  mihomo: { path: 'meta', extension: 'list' },
  stash: { path: 'stash', extension: 'list' },
  singbox: { path: 'singbox/version5', extension: 'srs' },
  surge: { path: 'surge', extension: 'list' },
  loon: { path: 'loon', extension: 'list' },
  shadowrocket: { path: 'shadowrocket', extension: 'list' },
  quantumultx: { path: 'quantumultx', extension: 'list' },
  egern: { path: 'egern', extension: 'yaml' },
}
const QUIXOTIC_HOST_PREFIXES: Record<string, string> = {
  'github.com': '/quixoticheart/rule-set/raw/refs/heads/ruleset/',
  'raw.githubusercontent.com': '/quixoticheart/rule-set/refs/heads/ruleset/',
}

export function getSubscriptionUrlName(rawUrl: string | undefined): string | undefined {
  const value = rawUrl?.trim()
  if (!value) return undefined
  try {
    return new URL(value).searchParams.get('name')?.trim() || undefined
  } catch {
    return undefined
  }
}

export function inferQuixoticRuleSetSourceFromUrl(rawUrl: string): { id: string; format: string } | null {
  let url: URL
  try { url = new URL(rawUrl.trim()) } catch { return null }
  if (url.protocol !== 'https:') return null
  const prefix = QUIXOTIC_HOST_PREFIXES[url.hostname.toLowerCase()]
  if (!prefix) return null
  let pathname: string
  try { pathname = decodeURIComponent(url.pathname) } catch { pathname = url.pathname }
  if (!pathname.toLowerCase().startsWith(prefix)) return null
  const repositoryPath = pathname.slice(prefix.length)

  for (const [format, target] of Object.entries(QUIXOTIC_FORMAT_PATHS)) {
    const dirPrefix = `${target.path}/`
    const suffix = `.${target.extension}`
    if (!repositoryPath.startsWith(dirPrefix) || !repositoryPath.endsWith(suffix)) continue
    const id = repositoryPath.slice(dirPrefix.length, -suffix.length)
    if (/^[a-z0-9][a-z0-9-]*$/.test(id)) return { id, format }
  }
  return null
}

export function buildQuixoticRuleSetUrl(id: string, format: string): string {
  const target = QUIXOTIC_FORMAT_PATHS[format] ?? QUIXOTIC_FORMAT_PATHS.mihomo!
  return `${QUIXOTIC_RAW_BASE}/${target.path}/${id}.${target.extension}`
}

export function resolveQuixoticRuleSetForExport(id: string, format: string): { url: string; format: string } {
  const nativeId = id === 'cncidr-resolve' && (format === 'singbox' || format === 'quantumultx') ? 'cncidr' : id
  const resolvedFormat = format in QUIXOTIC_FORMAT_PATHS ? format : 'mihomo'
  return { url: buildQuixoticRuleSetUrl(nativeId, resolvedFormat), format: resolvedFormat }
}

export interface RoutingPolicyScenario {
  id: RoutingPolicyScenarioId
  groupNames: string[]
}

export const RULE_TARGET_FOUNDATION_GROUP_NAMES = ['PROXY', 'DIRECT', 'REJECT'] as const
export const GLOBAL_NODE_OUTLET_GROUP_NAMES = ['全部节点', '节点选择', '自动选择', '故障切换'] as const
export const FOUNDATION_POLICY_GROUP_NAMES = [
  ...RULE_TARGET_FOUNDATION_GROUP_NAMES, ...GLOBAL_NODE_OUTLET_GROUP_NAMES,
] as const

export const ROUTING_POLICY_SCENARIOS: RoutingPolicyScenario[] = [
  { id: 'ai-development', groupNames: ['AI', 'GitHub', 'Google', 'Microsoft', 'Developer'] },
  { id: 'streaming', groupNames: ['Streaming'] },
  { id: 'communication', groupNames: ['Social'] },
  { id: 'gaming', groupNames: ['Gaming'] },
  { id: 'finance', groupNames: ['Crypto'] },
  { id: 'brokerage', groupNames: ['Broker'] },
  { id: 'diagnostics', groupNames: ['Speedtest'] },
  { id: 'platform', groupNames: ['Apple', 'Microsoft', 'Google'] },
]

export const DEFAULT_ROUTING_POLICY_SCENARIOS: RoutingPolicyScenarioId[] = ['ai-development', 'streaming', 'diagnostics']
export const ALL_ROUTING_POLICY_SCENARIO_IDS: RoutingPolicyScenarioId[] = ROUTING_POLICY_SCENARIOS.map((s) => s.id)

export function buildRoutingPolicyScenarioGroupNames(scenarioIds: RoutingPolicyScenarioId[]): string[] {
  const enabled = new Set(scenarioIds)
  return [...new Set([
    ...FOUNDATION_POLICY_GROUP_NAMES,
    ...ROUTING_POLICY_SCENARIOS.filter((s) => enabled.has(s.id)).flatMap((s) => s.groupNames),
  ])]
}
