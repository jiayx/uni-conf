import type { NormalizedProxyConfig, ProxyProtocol } from '@uni-conf/types'

export interface ProxyConnectionIdentityInput {
  protocol: ProxyProtocol | string
  server: string
  port: number
  parsedConfig?: NormalizedProxyConfig | Record<string, unknown> | string | null
  rawConfig?: Record<string, unknown> | string | null
}

const DISPLAY_ONLY_FIELDS = [
  'name', 'tag', 'ps', 'remark', 'remarks', 'country', 'countryCode', 'tags', 'sourceId',
  'protocol', 'type', 'server', 'server_port', 'port',
] as const
const NESTED_ENDPOINT_FIELDS = ['name', 'tag', 'ps', 'remark', 'remarks', 'server', 'server_port', 'port'] as const
const LABEL_REPLACEMENTS: Record<string, string> = { ',': '，', '=': '＝', ';': '；', '#': '＃' }

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** JSON with recursively sorted object keys and without undefined values. */
export function stableJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value))
}

/** Display-independent identity for one proxy connection. */
export function proxyConnectionFingerprint(input: ProxyConnectionIdentityInput): string {
  const parsed = parseRecord(input.parsedConfig)
  const raw = parseRecord(input.rawConfig)
  const config = Object.keys(parsed).length > 0 ? parsed : raw
  const protocol = String(input.protocol || config.protocol || config.type || '').trim().toLowerCase()
  const trimmedServer = String(input.server || config.server || '').trim()
  const server = (trimmedServer.startsWith('[') && trimmedServer.endsWith(']') ? trimmedServer.slice(1, -1) : trimmedServer).toLowerCase()
  const rawPort = Number(input.port || config.port || config.server_port || 0)
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65_535 ? rawPort : 0

  return stableJsonStringify({ protocol, server, port, config: stripDisplayOnlyProxyFields(config) })
}

export function sanitizeExportLabel(value: unknown): string {
  return Array.from(String(value ?? ''), (ch) => {
    const code = ch.charCodeAt(0)
    return code <= 0x1f || code === 0x7f ? ' ' : (LABEL_REPLACEMENTS[ch] ?? ch)
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJsonValue)
  if (!isPlainRecord(value)) return value
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) result[key] = canonicalizeJsonValue(value[key])
  }
  return result
}

function stripFields(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const result = { ...value }
  for (const key of keys) delete result[key]
  return result
}

function stripDisplayOnlyProxyFields(value: Record<string, unknown>): Record<string, unknown> {
  const result = stripFields(value, DISPLAY_ONLY_FIELDS)
  if (isPlainRecord(result.extra)) result.extra = stripFields(result.extra, NESTED_ENDPOINT_FIELDS)
  return result
}

function parseRecord(value: ProxyConnectionIdentityInput['parsedConfig']): Record<string, unknown> {
  if (isPlainRecord(value)) return value
  if (typeof value !== 'string' || !value) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return isPlainRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}
