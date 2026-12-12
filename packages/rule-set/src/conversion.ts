import * as yaml from 'js-yaml'
import type { RuleSetBehavior, RuleSetFormat } from '@uni-conf/types'
import { isMihomoMrs, parseMihomoMrs } from './codecs/mihomo-mrs'
import { isSingboxSrs, parseSingboxSrs } from './codecs/singbox-srs'
import { UTF8_DECODER } from './codecs/shared'
import { detectRuleSetFormat } from './detect'
import { resolveRuleSetRuleForTarget, type ConvertibleRuleSetTarget } from './rule-compatibility'

export type { ConvertibleRuleSetTarget } from './rule-compatibility'

export interface NormalizedRule {
  type: string
  payload: string
  noResolve?: boolean
}

export interface ParsedRuleSet {
  rules: NormalizedRule[]
  skippedRuleTypes: Record<string, number>
}

export interface RuleSetConversionResult {
  content: string
  contentType: string
  convertedRuleCount: number
  skippedRuleCount: number
  skippedRuleTypes: Record<string, number>
}

export interface RuleSetSourceDescriptor {
  format: RuleSetFormat
  behavior: RuleSetBehavior
}

const EGERN_FIELD_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['domain_set', 'DOMAIN'], ['domain_suffix_set', 'DOMAIN-SUFFIX'],
  ['domain_keyword_set', 'DOMAIN-KEYWORD'], ['domain_regex_set', 'DOMAIN-REGEX'],
  ['ip_cidr_set', 'IP-CIDR'], ['ip_cidr6_set', 'IP-CIDR6'],
  ['dest_port_set', 'DST-PORT'], ['protocol_set', 'PROTOCOL'],
]
const EGERN_KNOWN_KEYS = new Set([...EGERN_FIELD_PAIRS.map(([key]) => key), 'no_resolve'])
const EGERN_TYPE_TO_KEY = Object.fromEntries(EGERN_FIELD_PAIRS.map(([key, type]) => [type, key]))

const TEXT_TYPE_ALIASES: Record<string, string> = {
  HOST: 'DOMAIN', 'HOST-SUFFIX': 'DOMAIN-SUFFIX', 'HOST-KEYWORD': 'DOMAIN-KEYWORD',
  'IP6-CIDR': 'IP-CIDR6', PORT: 'DST-PORT', 'DEST-PORT': 'DST-PORT',
}
const SINGBOX_CONDITION_FAMILIES: ReadonlyArray<ReadonlyArray<readonly [string, string]>> = [
  [['domain', 'DOMAIN'], ['domain_suffix', 'DOMAIN-SUFFIX'], ['domain_keyword', 'DOMAIN-KEYWORD'], ['domain_regex', 'DOMAIN-REGEX']],
  [['ip_cidr', 'IP-CIDR']],
  [['source_ip_cidr', 'SRC-IP-CIDR']],
  [['port', 'DST-PORT'], ['port_range', 'DST-PORT']],
  [['source_port', 'SRC-PORT'], ['source_port_range', 'SRC-PORT']],
  [['network', 'NETWORK']],
  [['protocol', 'PROTOCOL']],
]
const SINGBOX_KNOWN_KEYS = new Set(SINGBOX_CONDITION_FAMILIES.flat().map(([key]) => key))
const SINGBOX_EXPORT_KEYS: Record<string, string> = {
  DOMAIN: 'domain', 'DOMAIN-SUFFIX': 'domain_suffix', 'DOMAIN-KEYWORD': 'domain_keyword',
  'DOMAIN-REGEX': 'domain_regex', 'IP-CIDR': 'ip_cidr', 'IP-CIDR6': 'ip_cidr', 'SRC-IP-CIDR': 'source_ip_cidr',
}
const PORTABLE_TEXT_TYPES = new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'IP-CIDR', 'IP-CIDR6'])
const QX_TYPE_ALIASES: Record<string, string> = {
  DOMAIN: 'HOST', 'DOMAIN-SUFFIX': 'HOST-SUFFIX', 'DOMAIN-KEYWORD': 'HOST-KEYWORD', 'IP-CIDR6': 'IP6-CIDR',
}
const MIHOMO_CLASSICAL_TYPES = new Set([
  'DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-REGEX',
  'IP-CIDR', 'IP-CIDR6', 'SRC-IP-CIDR', 'DST-PORT', 'SRC-PORT',
])

type PortPayload = { kind: 'single'; port: number } | { kind: 'range'; range: string }

function parsePortPayload(value: string): PortPayload | null {
  const payload = value.trim()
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

function isValidPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

function buildResult(
  content: string,
  contentType: string,
  convertedRuleCount: number,
  skippedRuleTypes: Record<string, number>,
): RuleSetConversionResult {
  return {
    content,
    contentType,
    convertedRuleCount,
    skippedRuleCount: Object.values(skippedRuleTypes).reduce((sum, count) => sum + count, 0),
    skippedRuleTypes,
  }
}

export function convertRuleSetContent(
  source: RuleSetSourceDescriptor,
  target: ConvertibleRuleSetTarget,
  content: string | Uint8Array,
): RuleSetConversionResult {
  const parsed = parseRuleSetContent(source, content)
  if (parsed.rules.length === 0) throw new Error('No safely convertible rules were found')
  if (target === 'egern') return convertToEgernSource(parsed)

  const skipped = { ...parsed.skippedRuleTypes }
  if (target === 'singbox') {
    const rules = parsed.rules.flatMap((rule) => {
      if (rule.noResolve && rule.type !== 'IP-CIDR' && rule.type !== 'IP-CIDR6') {
        incrementCount(skipped, `${rule.type}-NO-RESOLVE`)
        return []
      }
      const converted = ruleToSingboxSource(rule)
      if (!converted) incrementCount(skipped, rule.type)
      return converted ? [converted] : []
    })
    if (rules.length === 0) throw new Error('No rules can be represented safely in sing-box source format')
    return buildResult(JSON.stringify({ version: 3, rules }, null, 2), 'application/json; charset=utf-8', rules.length, skipped)
  }

  if (target === 'mihomo') {
    const payload = parsed.rules.flatMap((rule) => {
      if (rule.noResolve && source.behavior !== 'classical') {
        incrementCount(skipped, `${rule.type}-NO-RESOLVE`)
        return []
      }
      const converted = ruleToMihomoPayload(rule, source.behavior)
      if (!converted) incrementCount(skipped, rule.type)
      return converted ? [converted] : []
    })
    if (payload.length === 0) throw new Error('No rules can be represented safely in Mihomo provider format')
    return buildResult(yaml.dump({ payload }, { lineWidth: -1, noRefs: true }), 'text/yaml; charset=utf-8', payload.length, skipped)
  }

  const lines = parsed.rules.flatMap((rule) => {
    const converted = ruleToTextClient(rule, target)
    if (!converted) incrementCount(skipped, rule.type)
    else if (rule.noResolve && target === 'quantumultx') incrementCount(skipped, `${rule.type}-NO-RESOLVE`)
    return converted ? [converted] : []
  })
  if (lines.length === 0) throw new Error(`No rules can be represented safely in ${target} source format`)
  return buildResult(`${lines.join('\n')}\n`, 'text/plain; charset=utf-8', lines.length, skipped)
}

export function parseRuleSetContent(source: RuleSetSourceDescriptor, content: string | Uint8Array): ParsedRuleSet {
  if (content instanceof Uint8Array) {
    if (isSingboxSrs(content)) return parseSingboxRules(parseSingboxSrs(content).rules)
    if (isMihomoMrs(content)) return parseMrsSource(content, source.behavior)
    return parseRuleSetContent(source, UTF8_DECODER.decode(content))
  }
  if (source.format === 'mrs') throw new Error('MRS source must be binary')
  if (source.format === 'singbox') return parseSingboxSource(content)
  if (source.format === 'egern') return parseEgernSource(content)
  if (source.format === 'text') {
    const detected = detectRuleSetFormat(content)
    if (detected?.format === 'singbox') return parseSingboxSource(content)
    if (detected?.format === 'egern') return parseEgernSource(content)
  }
  return parseTextSource(content, source.behavior)
}

function parseMrsSource(content: Uint8Array, behavior: RuleSetBehavior): ParsedRuleSet {
  if (behavior === 'classical') throw new Error('MRS does not support classical behavior')
  const parsed = parseMihomoMrs(content, { expectedBehavior: behavior })
  return parseTextSource(parsed.rules.join('\n'), parsed.behavior)
}

function parseEgernSource(content: string): ParsedRuleSet {
  const document = yaml.load(content) as unknown
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('Egern source rule set must be a YAML object')
  }
  const source = document as Record<string, unknown>
  const rules: NormalizedRule[] = []
  const skippedRuleTypes: Record<string, number> = {}
  for (const [key, type] of EGERN_FIELD_PAIRS) {
    const values = source[key]
    if (values === undefined) continue
    if (!Array.isArray(values)) {
      incrementCount(skippedRuleTypes, `INVALID-${formatEgernRuleType(key)}`)
      continue
    }
    for (const value of values) {
      if (typeof value !== 'string' && typeof value !== 'number') {
        incrementCount(skippedRuleTypes, `INVALID-${type}`)
        continue
      }
      const rule: NormalizedRule = {
        type,
        payload: String(value),
        noResolve: Boolean(source['no_resolve']) && (type === 'IP-CIDR' || type === 'IP-CIDR6'),
      }
      if (isValidNormalizedRule(rule)) rules.push(rule)
      else incrementCount(skippedRuleTypes, `INVALID-${type}`)
    }
  }
  for (const [key, value] of Object.entries(source)) {
    if (!EGERN_KNOWN_KEYS.has(key) && isPopulatedCondition(value)) {
      incrementCount(skippedRuleTypes, formatEgernRuleType(key), Array.isArray(value) ? Math.max(value.length, 1) : 1)
    }
  }
  return { rules, skippedRuleTypes }
}

function convertToEgernSource(parsed: ParsedRuleSet): RuleSetConversionResult {
  const result: Record<string, Array<string | number>> = {}
  const skippedRuleTypes = { ...parsed.skippedRuleTypes }
  let convertedRuleCount = 0
  for (const rule of parsed.rules) {
    const resolution = rule.type === 'NETWORK' || rule.type === 'PROTOCOL'
      ? resolveRuleSetRuleForTarget(rule.type, rule.payload, 'egern')
      : { level: 'full' as const, type: rule.type, payload: rule.payload }
    const key = resolution.level === 'unsupported' ? undefined : EGERN_TYPE_TO_KEY[resolution.type]
    // Egern's no_resolve is set-wide; applying it to a mixed source would alter other rules.
    if (!key || rule.noResolve) {
      incrementCount(skippedRuleTypes, rule.noResolve ? `${rule.type}-NO-RESOLVE` : rule.type)
      continue
    }
    const value = key === 'dest_port_set' && /^\d+$/.test(resolution.payload)
      ? Number(resolution.payload)
      : key === 'protocol_set' ? resolution.payload.toLowerCase() : resolution.payload
    ;(result[key] ??= []).push(value)
    convertedRuleCount += 1
  }
  if (convertedRuleCount === 0) throw new Error('No rules can be represented safely in Egern source format')
  return buildResult(yaml.dump(result, { lineWidth: -1, noRefs: true }), 'text/yaml; charset=utf-8', convertedRuleCount, skippedRuleTypes)
}

function formatEgernRuleType(key: string): string {
  return key.replace(/_set$/i, '').replace(/_/g, '-').toUpperCase()
}

function parseTextSource(content: string, behavior: RuleSetBehavior): ParsedRuleSet {
  const rules: NormalizedRule[] = []
  const skippedRuleTypes: Record<string, number> = {}
  for (const value of extractTextRuleValues(content)) {
    if (typeof value !== 'string') {
      incrementCount(skippedRuleTypes, behavior === 'domain' ? 'INVALID-DOMAIN' : behavior === 'ipcidr' ? 'INVALID-CIDR' : 'INVALID')
      continue
    }
    const parsed = parseTextRule(value, behavior)
    if ('rule' in parsed) rules.push(parsed.rule)
    else incrementCount(skippedRuleTypes, parsed.skipReason)
  }
  return { rules, skippedRuleTypes }
}

function extractTextRuleValues(content: string): unknown[] {
  try {
    const document = yaml.load(content) as unknown
    if (document && typeof document === 'object' && !Array.isArray(document)) {
      const payload = (document as Record<string, unknown>)['payload']
      if (Array.isArray(payload)) return payload
      if (payload !== undefined) return [payload]
    }
    if (Array.isArray(document)) return document
  } catch {
    // Plain lists are handled line by line below.
  }
  return content.split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-+]\s+/, ''))
    .filter((line) => Boolean(line) && !line.startsWith('#') && !line.startsWith('//'))
}

function parseTextRule(value: string, behavior: RuleSetBehavior): { rule: NormalizedRule } | { skipReason: string } {
  const text = value.trim()
  if (behavior === 'domain') {
    if (!text) return { skipReason: 'INVALID-DOMAIN' }
    const suffix = text.startsWith('+.') ? text.slice(2) : text.startsWith('.') ? text.slice(1) : null
    const payload = suffix ?? text
    return isValidDomainPayload(payload)
      ? { rule: { type: suffix === null ? 'DOMAIN' : 'DOMAIN-SUFFIX', payload } }
      : { skipReason: 'INVALID-DOMAIN' }
  }
  if (behavior === 'ipcidr') {
    return text && isValidCidr(text)
      ? { rule: { type: text.includes(':') ? 'IP-CIDR6' : 'IP-CIDR', payload: text } }
      : { skipReason: 'INVALID-CIDR' }
  }

  const [rawType = '', rawPayload = '', ...rawOptions] = text.split(',').map((part) => part.trim())
  const upperType = rawType.toUpperCase()
  if (!/^[A-Z][A-Z0-9-]*$/.test(upperType)) return { skipReason: 'INVALID' }
  const baseType = TEXT_TYPE_ALIASES[upperType] ?? upperType
  const options = rawOptions.map((option) => option.toLowerCase()).filter(Boolean)
  const unknownOption = options.find((option) => option !== 'no-resolve' && option !== 'src')
  if (unknownOption) {
    const clean = unknownOption.replaceAll('_', '-').replace(/[^a-z0-9-]/gi, '').toUpperCase() || 'UNKNOWN'
    return { skipReason: `${baseType}-OPTION-${clean}` }
  }
  const hasSrc = options.includes('src')
  const noResolve = options.includes('no-resolve')
  const isIp = baseType === 'IP-CIDR' || baseType === 'IP-CIDR6'
  if (hasSrc) {
    if (!isIp) return { skipReason: `${baseType}-OPTION-SRC` }
    if (noResolve) return { skipReason: 'SRC-IP-CIDR-NO-RESOLVE' }
  } else if (noResolve && !isIp) {
    return { skipReason: `${baseType}-OPTION-NO-RESOLVE` }
  }
  if (rawType !== upperType || !rawPayload) return { skipReason: `INVALID-${baseType}` }

  const type = hasSrc ? 'SRC-IP-CIDR' : baseType
  let payload = rawPayload
  if (type === 'DST-PORT' || type === 'SRC-PORT') {
    const parsedPort = parsePortPayload(rawPayload)
    if (!parsedPort) return { skipReason: `INVALID-${baseType}` }
    payload = parsedPort.kind === 'single' ? String(parsedPort.port) : parsedPort.range.replace(':', '-')
  }
  const rule: NormalizedRule = { type, payload, noResolve }
  return isValidNormalizedRule(rule) ? { rule } : { skipReason: `INVALID-${baseType}` }
}

function parseSingboxSource(content: string): ParsedRuleSet {
  const document = JSON.parse(content) as { rules?: unknown[] }
  if (!Array.isArray(document.rules)) throw new Error('sing-box source rule set has no rules array')
  return parseSingboxRules(document.rules)
}

function parseSingboxRules(sourceRules: unknown[]): ParsedRuleSet {
  const rules: NormalizedRule[] = []
  const skippedRuleTypes: Record<string, number> = {}
  for (const item of sourceRules) {
    const converted = normalizeSingboxRule(item)
    rules.push(...converted.rules)
    for (const [type, count] of Object.entries(converted.skippedRuleTypes)) incrementCount(skippedRuleTypes, type, count)
  }
  return { rules, skippedRuleTypes }
}

function normalizeSingboxRule(value: unknown): ParsedRuleSet {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { rules: [], skippedRuleTypes: { INVALID: 1 } }
  const rule = value as Record<string, unknown>
  if (rule['invert']) return { rules: [], skippedRuleTypes: { INVERT: 1 } }
  if (rule['action']) return { rules: [], skippedRuleTypes: { ACTION: 1 } }
  if (rule['rule_set']) return { rules: [], skippedRuleTypes: { 'RULE-SET': 1 } }

  const populatedFamilies = SINGBOX_CONDITION_FAMILIES
    .map((family) => family.filter(([key]) => Array.isArray(rule[key]) && (rule[key] as unknown[]).length > 0))
    .filter((family) => family.length > 0)
  const unknownKeys = Object.entries(rule)
    .filter(([key, item]) => key !== 'type' && !SINGBOX_KNOWN_KEYS.has(key) && isPopulatedCondition(item))
    .map(([key]) => key)
  // Items within one condition family are OR; different families are AND.
  if (populatedFamilies.length + unknownKeys.length !== 1) return { rules: [], skippedRuleTypes: { COMPOUND: 1 } }
  if (unknownKeys.length === 1) {
    return { rules: [], skippedRuleTypes: { [unknownKeys[0]!.replaceAll('_', '-').toUpperCase()]: 1 } }
  }

  const rules: NormalizedRule[] = []
  const skippedRuleTypes: Record<string, number> = {}
  for (const [key, type] of populatedFamilies[0]!) {
    const portKind = key === 'port' || key === 'source_port' ? 'single' : key === 'port_range' || key === 'source_port_range' ? 'range' : null
    for (const item of rule[key] as unknown[]) {
      if (typeof item !== 'string' && typeof item !== 'number') {
        incrementCount(skippedRuleTypes, `INVALID-${type}`)
        continue
      }
      const rawPayload = String(item)
      const parsedPort = portKind ? parsePortPayload(rawPayload) : null
      if (portKind && (!parsedPort || parsedPort.kind !== portKind)) {
        incrementCount(skippedRuleTypes, `INVALID-${type}`)
        continue
      }
      const payload = parsedPort
        ? parsedPort.kind === 'single' ? String(parsedPort.port) : parsedPort.range.replace(':', '-')
        : rawPayload
      const resolvedType = type === 'IP-CIDR' && payload.includes(':') ? 'IP-CIDR6' : type
      const normalized = { type: resolvedType, payload }
      if (isValidNormalizedRule(normalized)) rules.push(normalized)
      else incrementCount(skippedRuleTypes, `INVALID-${resolvedType}`)
    }
  }
  return { rules, skippedRuleTypes }
}

function ruleToSingboxSource(rule: NormalizedRule): Record<string, unknown> | null {
  if (rule.type === 'NETWORK' || rule.type === 'PROTOCOL') {
    const resolution = resolveRuleSetRuleForTarget(rule.type, rule.payload, 'singbox')
    if (resolution.level === 'unsupported') return null
    const key = resolution.type === 'NETWORK' ? 'network' : resolution.type === 'PROTOCOL' ? 'protocol' : null
    return key ? { [key]: [resolution.payload] } : null
  }
  if (rule.type === 'DST-PORT' || rule.type === 'SRC-PORT') {
    const parsed = parsePortPayload(rule.payload)
    if (!parsed) return null
    const field = rule.type === 'DST-PORT' ? 'port' : 'source_port'
    return parsed.kind === 'single' ? { [field]: [parsed.port] } : { [`${field}_range`]: [parsed.range] }
  }
  const key = SINGBOX_EXPORT_KEYS[rule.type]
  return key ? { [key]: [rule.payload] } : null
}

function ruleToTextClient(
  rule: NormalizedRule,
  target: Exclude<ConvertibleRuleSetTarget, 'mihomo' | 'singbox' | 'egern'>,
): string | null {
  if (rule.type === 'NETWORK' || rule.type === 'PROTOCOL') {
    const resolution = resolveRuleSetRuleForTarget(rule.type, rule.payload, target)
    return resolution.level === 'unsupported' ? null : `${resolution.type},${resolution.payload}`
  }
  let targetType: string
  if (PORTABLE_TEXT_TYPES.has(rule.type)) {
    targetType = target === 'quantumultx' ? (QX_TYPE_ALIASES[rule.type] ?? rule.type) : rule.type
  } else if (rule.type === 'DST-PORT') {
    if (target === 'quantumultx') return null
    targetType = target === 'surge' || target === 'loon' ? 'DEST-PORT' : 'DST-PORT'
  } else if (rule.type === 'SRC-PORT') {
    if (target !== 'surge' && target !== 'loon') return null
    targetType = 'SRC-PORT'
  } else {
    return null
  }
  return `${targetType},${rule.payload}${rule.noResolve && target !== 'quantumultx' ? ',no-resolve' : ''}`
}

function ruleToMihomoPayload(rule: NormalizedRule, behavior: RuleSetBehavior): string | null {
  if (behavior === 'domain') return rule.type === 'DOMAIN-SUFFIX' ? `+.${rule.payload}` : rule.type === 'DOMAIN' ? rule.payload : null
  if (behavior === 'ipcidr') return rule.type === 'IP-CIDR' || rule.type === 'IP-CIDR6' ? rule.payload : null
  if (rule.type === 'NETWORK' || rule.type === 'PROTOCOL') {
    const resolution = resolveRuleSetRuleForTarget(rule.type, rule.payload, 'mihomo')
    return resolution.level === 'unsupported' ? null : `${resolution.type},${resolution.payload}`
  }
  if (!MIHOMO_CLASSICAL_TYPES.has(rule.type)) return null
  return `${rule.type},${rule.payload}${rule.noResolve ? ',no-resolve' : ''}`
}

function isValidNormalizedRule(rule: NormalizedRule): boolean {
  if (rule.type === 'DOMAIN' || rule.type === 'DOMAIN-SUFFIX') return isValidDomainPayload(rule.payload)
  if (rule.type === 'DOMAIN-KEYWORD') return Boolean(rule.payload) && !/[\s,]/.test(rule.payload)
  if (rule.type === 'DOMAIN-REGEX') {
    try { new RegExp(rule.payload); return true } catch { return false }
  }
  if (rule.type === 'IP-CIDR' || rule.type === 'IP-CIDR6' || rule.type === 'SRC-IP-CIDR') return isValidCidr(rule.payload)
  if (rule.type === 'DST-PORT' || rule.type === 'SRC-PORT') return parsePortPayload(rule.payload) !== null
  if (rule.type === 'NETWORK') return ['tcp', 'udp', 'icmp'].includes(rule.payload.toLowerCase())
  if (rule.type === 'PROTOCOL') return /^[a-z0-9][a-z0-9_-]*$/i.test(rule.payload)
  return Boolean(rule.payload)
}

function isValidDomainPayload(value: string): boolean {
  const payload = value.trim()
  if (!payload || payload.length > 253 || /[\s,/:?#*]/.test(payload)) return false
  try {
    const hostname = new URL(`http://${payload}/`).hostname
    return Boolean(hostname) && hostname !== '.'
  } catch {
    return false
  }
}

function isValidCidr(value: string): boolean {
  const match = value.trim().match(/^(.+)\/(\d{1,3})$/)
  if (!match) return false
  const address = match[1]!
  const prefix = Number(match[2])
  if (address.includes(':')) {
    if (prefix < 0 || prefix > 128 || !/^[\da-f:.]+$/i.test(address)) return false
    try { new URL(`http://[${address}]/`); return true } catch { return false }
  }
  if (prefix < 0 || prefix > 32) return false
  const octets = address.split('.')
  return octets.length === 4 && octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function isPopulatedCondition(value: unknown): boolean {
  if (Array.isArray(value) || typeof value === 'string') return value.length > 0
  if (typeof value === 'boolean') return value
  return value !== null && value !== undefined
}

function incrementCount(counts: Record<string, number>, type: string, amount = 1): void {
  counts[type] = (counts[type] ?? 0) + amount
}
