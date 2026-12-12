import { Unzlib } from 'fflate'
import {
  ByteReader,
  UTF8_DECODER,
  bytesToBigInt,
  decodeSuccinctTrie,
  decompressStreamLimited,
  formatIp,
  rangeToCidrs,
} from './shared'

export interface SingboxSrsResult {
  version: number
  rules: Record<string, unknown>[]
}

const MAGIC = [0x53, 0x52, 0x53]
const CURRENT_VERSION = 5
const DEFAULT_MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024
const DEFAULT_MAX_VALUES = 1_000_000
const MAX_LOGICAL_DEPTH = 64
const INTERFACE_TYPES = ['wifi', 'cellular', 'ethernet', 'other'] as const
const PREFIX_LABEL = '\r'
const ROOT_LABEL = '\n'
const ADGUARD_SUFFIX_LABEL = '\b'

type RuleItemKind = 'string-list' | 'uint16-list' | 'ip-set' | 'bool-true' | 'domain' | 'adguard' | 'network-type' | 'iface-addr' | 'prefix-list'

const RULE_ITEMS: Record<number, { field: string; kind: RuleItemKind; minVersion?: number }> = {
  0: { field: 'query_type', kind: 'uint16-list' },
  1: { field: 'network', kind: 'string-list' },
  2: { field: 'domain', kind: 'domain' },
  3: { field: 'domain_keyword', kind: 'string-list' },
  4: { field: 'domain_regex', kind: 'string-list' },
  5: { field: 'source_ip_cidr', kind: 'ip-set' },
  6: { field: 'ip_cidr', kind: 'ip-set' },
  7: { field: 'source_port', kind: 'uint16-list' },
  8: { field: 'source_port_range', kind: 'string-list' },
  9: { field: 'port', kind: 'uint16-list' },
  10: { field: 'port_range', kind: 'string-list' },
  11: { field: 'process_name', kind: 'string-list' },
  12: { field: 'process_path', kind: 'string-list' },
  13: { field: 'package_name', kind: 'string-list' },
  14: { field: 'wifi_ssid', kind: 'string-list' },
  15: { field: 'wifi_bssid', kind: 'string-list' },
  16: { field: 'adguard_domain', kind: 'adguard', minVersion: 2 },
  17: { field: 'process_path_regex', kind: 'string-list' },
  18: { field: 'network_type', kind: 'network-type', minVersion: 3 },
  19: { field: 'network_is_expensive', kind: 'bool-true', minVersion: 3 },
  20: { field: 'network_is_constrained', kind: 'bool-true', minVersion: 3 },
  21: { field: 'network_interface_address', kind: 'iface-addr', minVersion: 4 },
  22: { field: 'default_interface_address', kind: 'prefix-list', minVersion: 4 },
  23: { field: 'package_name_regex', kind: 'string-list', minVersion: 5 },
}

export function isSingboxSrs(input: Uint8Array): boolean {
  return input.byteLength >= MAGIC.length && MAGIC.every((byte, index) => input[index] === byte)
}

export function parseSingboxSrs(
  input: Uint8Array,
  options: { maxDecompressedBytes?: number; maxValues?: number } = {},
): SingboxSrsResult {
  if (input.byteLength < 5) throw new Error('SRS file is too short')
  if (!isSingboxSrs(input)) throw new Error('Invalid SRS magic')
  const version = input[3]!
  if (version < 1 || version > CURRENT_VERSION) throw new Error(`Unsupported SRS version ${version}`)

  const decompressed = decompressStreamLimited(
    input.subarray(4),
    options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES,
    'SRS',
    'SRS zlib',
    (onData) => new Unzlib(onData),
  )
  const reader = new SrsReader(decompressed, options.maxValues ?? DEFAULT_MAX_VALUES)
  const ruleCount = reader.readCount('rule count')
  const rules = Array.from({ length: ruleCount }, () => readRule(reader, version, 0))
  if (!reader.done) throw new Error('SRS contains trailing data')
  return { version, rules }
}

function readRule(reader: SrsReader, version: number, depth: number): Record<string, unknown> {
  if (depth > MAX_LOGICAL_DEPTH) throw new Error('SRS logical rule nesting is too deep')
  const type = reader.readUint8()
  if (type === 0) return readDefaultRule(reader, version)
  if (type !== 1) throw new Error(`Unknown SRS rule type ${type}`)

  const modeByte = reader.readUint8()
  if (modeByte !== 0 && modeByte !== 1) throw new Error(`Unknown SRS logical mode ${modeByte}`)
  const count = reader.readCount('logical rule count')
  const result: Record<string, unknown> = {
    type: 'logical',
    mode: modeByte === 0 ? 'and' : 'or',
    rules: Array.from({ length: count }, () => readRule(reader, version, depth + 1)),
  }
  if (reader.readBool()) result.invert = true
  return result
}

function readDefaultRule(reader: SrsReader, version: number): Record<string, unknown> {
  const rule: Record<string, unknown> = {}
  while (true) {
    const item = reader.readUint8()
    if (item === 0xff) {
      if (reader.readBool()) rule.invert = true
      return rule
    }
    const spec = RULE_ITEMS[item]
    if (!spec) throw new Error(`Unknown SRS rule item ${item}`)
    if (spec.minVersion && version < spec.minVersion) {
      throw new Error(`${spec.field} is not valid in SRS version ${version}`)
    }
    if (spec.kind === 'domain') {
      const matcher = readDomainMatcher(reader)
      if (matcher.domain.length > 0) rule.domain = matcher.domain
      if (matcher.domainSuffix.length > 0) rule.domain_suffix = matcher.domainSuffix
    } else if (spec.kind === 'string-list') rule[spec.field] = reader.readStringList()
    else if (spec.kind === 'uint16-list') rule[spec.field] = reader.readUint16List()
    else if (spec.kind === 'ip-set') rule[spec.field] = readIpSet(reader)
    else if (spec.kind === 'bool-true') rule[spec.field] = true
    else if (spec.kind === 'adguard') rule[spec.field] = readAdGuardMatcher(reader)
    else if (spec.kind === 'network-type') rule[spec.field] = reader.readUint8List().map((v) => INTERFACE_TYPES[v] ?? v)
    else if (spec.kind === 'iface-addr') rule[spec.field] = readNetworkInterfaceAddresses(reader)
    else if (spec.kind === 'prefix-list') rule[spec.field] = readPrefixList(reader)
  }
}

function readDomainMatcher(reader: SrsReader): { domain: string[]; domainSuffix: string[] } {
  const domain = new Set<string>()
  const rawPrefixes = new Set<string>()
  const domainSuffix: string[] = []
  for (const rawKey of readSuccinctKeys(reader)) {
    const key = Array.from(rawKey).reverse().join('')
    if (key.startsWith(PREFIX_LABEL)) rawPrefixes.add(key.slice(1))
    else if (key.startsWith(ROOT_LABEL)) domainSuffix.push(key.slice(1))
    else domain.add(key)
  }
  for (const prefix of rawPrefixes) {
    domainSuffix.push(prefix.startsWith('.') && domain.delete(prefix.slice(1)) ? prefix.slice(1) : prefix)
  }
  return { domain: [...domain].sort(), domainSuffix: [...new Set(domainSuffix)].sort() }
}

function readAdGuardMatcher(reader: SrsReader): string[] {
  return readSuccinctKeys(reader).map((rawKey) => {
    let key = Array.from(rawKey).reverse().join('')
    let prefix = ''
    if (key.startsWith(PREFIX_LABEL)) key = key.slice(1)
    else if (key.startsWith(ROOT_LABEL)) { key = key.slice(1); prefix = '||' }
    else prefix = '|'
    const end = key.endsWith(ADGUARD_SUFFIX_LABEL) ? (key = key.slice(0, -1), '') : '^'
    return `${prefix}${key}${end}`
  })
}

function readSuccinctKeys(reader: SrsReader): string[] {
  reader.readUint8() // Reserved matcher version byte.
  return decodeSuccinctTrie({
    leaves: reader.readUint64Words(),
    labelBitmap: reader.readUint64Words(),
    labels: reader.readBytes(reader.readCount('matcher label count')),
    errorPrefix: 'SRS matcher',
  })
}

function readIpSet(reader: SrsReader): string[] {
  if (reader.readUint8() !== 1) throw new Error('Unsupported SRS IP-set version')
  const rangeCount = reader.readUint64Count('IP range count')
  const result: string[] = []
  for (let index = 0; index < rangeCount; index += 1) {
    const start = reader.readAddress()
    const end = reader.readAddress()
    if (start.byteLength !== end.byteLength) throw new Error('Invalid mixed-family SRS IP range')
    const cidrs = rangeToCidrs(bytesToBigInt(start), bytesToBigInt(end), start.byteLength === 4 ? 32 : 128, 'Invalid SRS IP range')
    result.push(...cidrs)
    reader.consumeValue(cidrs.length)
  }
  return result
}

function readNetworkInterfaceAddresses(reader: SrsReader): Record<string, string[]> {
  const count = reader.readCount('network interface address count')
  const result: Record<string, string[]> = {}
  for (let index = 0; index < count; index += 1) {
    const type = reader.readUint8()
    result[INTERFACE_TYPES[type] ?? String(type)] = readPrefixList(reader)
  }
  return result
}

function readPrefixList(reader: SrsReader): string[] {
  return Array.from({ length: reader.readCount('prefix count') }, () => reader.readPrefix())
}

class SrsReader extends ByteReader {
  private consumedValues = 0
  private readonly maxValues: number

  constructor(value: Uint8Array, maxValues: number) {
    super(value, 'SRS')
    if (!Number.isSafeInteger(maxValues) || maxValues <= 0) throw new Error('Invalid SRS value limit')
    this.maxValues = maxValues
  }

  readBool(): boolean {
    const value = this.readUint8()
    if (value !== 0 && value !== 1) throw new Error('Invalid SRS boolean')
    return value === 1
  }

  readCount(label: string): number {
    const count = this.readUvarint(label)
    this.consumeValue(count)
    return count
  }

  readUint64Count(label: string): number {
    const count = this.readUint64Length(label)
    this.consumeValue(count)
    return count
  }

  readStringList(): string[] {
    return Array.from({ length: this.readCount('string count') }, () =>
      UTF8_DECODER.decode(this.readBytes(this.readUvarint('string length'))),
    )
  }

  readUint8List(): number[] {
    return [...this.readBytes(this.readCount('uint8 count'))]
  }

  readUint16List(): number[] {
    return Array.from({ length: this.readCount('uint16 count') }, () => {
      const bytes = this.readBytes(2)
      return bytes[0]! * 256 + bytes[1]!
    })
  }

  readUint64Words(): Uint8Array {
    const count = this.readCount('bitmap word count')
    if (count > Math.floor(this.remaining / 8)) throw new Error('Invalid SRS bitmap length')
    return this.readBytes(count * 8)
  }

  readAddress(): Uint8Array {
    const length = this.readUvarint('IP address length')
    if (length !== 4 && length !== 16) throw new Error('Invalid SRS IP address length')
    return this.readBytes(length)
  }

  readPrefix(): string {
    const address = this.readAddress()
    const bits = this.readUint8()
    const width = address.byteLength === 4 ? 32 : 128
    if (bits > width) throw new Error('Invalid SRS IP prefix')
    this.consumeValue()
    return `${formatIp(bytesToBigInt(address), width)}/${bits}`
  }

  consumeValue(count = 1): void {
    this.consumedValues += count
    if (this.consumedValues > this.maxValues) throw new Error('SRS value count exceeds the safety limit')
  }

  private readUvarint(label: string): number {
    let value = 0n
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = this.readUint8()
      value |= BigInt(byte & 0x7f) << shift
      if ((byte & 0x80) === 0) {
        if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`Invalid ${label}`)
        return Number(value)
      }
    }
    throw new Error(`Invalid ${label}`)
  }
}
