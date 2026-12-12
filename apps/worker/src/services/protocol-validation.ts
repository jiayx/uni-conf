import { isPlainRecord } from '@uni-conf/shared'
import { PROTOCOL_FORM_FIELDS, PROXY_PROTOCOL_REGISTRY, type ProtocolFieldDefinition, type ProxyProtocol } from '@uni-conf/types'
import { safeJsonRecord } from '../generators/common'

export function isUsableProxyProtocol(value: unknown): value is ProxyProtocol {
  return typeof value === 'string'
    && value in PROXY_PROTOCOL_REGISTRY
    && PROXY_PROTOCOL_REGISTRY[value as ProxyProtocol].mainstream === true
}

export function missingRequiredProtocolFields(
  protocol: ProxyProtocol,
  parsedConfig: unknown,
  rawConfig: unknown,
): string[] {
  const parsed = safeJsonRecord(parsedConfig)
  const raw = safeJsonRecord(rawConfig)
  const extra = safeJsonRecord(parsed.extra)
  const fields = PROTOCOL_FORM_FIELDS[protocol] as readonly ProtocolFieldDefinition[]
  return fields
    .filter(field => 'required' in field && field.required)
    .filter((field) => {
      const values = [
        extra[field.key],
        parsed[field.key],
        raw[field.key],
        ...Object.values(field.nativeKeys ?? {}).map(path =>
          path.split('.').reduce<unknown>((cur, key) => (isPlainRecord(cur) ? cur[key] : undefined), raw),
        ),
        field.defaultValue,
      ]
      return values.every(v => v == null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0))
    })
    .map(field => field.key)
}
