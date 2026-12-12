import { Decompress } from 'fzstd'
import { ByteReader, bytesToBigInt, decodeSuccinctTrie, decompressStreamLimited, rangeToCidrs } from './shared'

export type MihomoMrsBehavior = 'domain' | 'ipcidr'

export interface MihomoMrsResult {
  behavior: MihomoMrsBehavior
  declaredRuleCount: number
  rules: string[]
}

const MRS_MAGIC = [0x4d, 0x52, 0x53, 0x01]
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd]
const IPV4_MAPPED_PREFIX = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff])
const DEFAULT_MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024
const DEFAULT_MAX_RULES = 1_000_000

export function isMihomoMrs(input: Uint8Array): boolean {
  return input.byteLength >= ZSTD_MAGIC.length && ZSTD_MAGIC.every((byte, index) => input[index] === byte)
}

export function parseMihomoMrs(
  compressed: Uint8Array,
  options: { expectedBehavior?: MihomoMrsBehavior; maxDecompressedBytes?: number; maxRules?: number } = {},
): MihomoMrsResult {
  const bytes = decompressStreamLimited(
    compressed,
    options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES,
    '',
    'MRS Zstandard',
    (onData) => new Decompress(onData),
  )
  const reader = new MrsReader(bytes)
  for (const expected of MRS_MAGIC) {
    if (reader.readUint8() !== expected) throw new Error('Invalid MRS magic or version')
  }

  const behaviorByte = reader.readUint8()
  const behavior = behaviorByte === 0 ? 'domain' : behaviorByte === 1 ? 'ipcidr' : null
  if (!behavior) throw new Error('MRS only supports domain and ipcidr behaviors')
  if (options.expectedBehavior && behavior !== options.expectedBehavior) {
    throw new Error(`MRS behavior is ${behavior}, expected ${options.expectedBehavior}`)
  }

  const maxRules = options.maxRules ?? DEFAULT_MAX_RULES
  const declaredRuleCount = reader.readUint64Length('rule count')
  if (declaredRuleCount > maxRules) throw new Error('MRS rule count exceeds the safety limit')
  reader.readBytes(reader.readUint64Length('reserved data length'))

  const rules = behavior === 'domain' ? readDomainRules(reader, maxRules) : readIpCidrRules(reader, maxRules)
  if (!reader.done) throw new Error('MRS contains trailing data')
  return { behavior, declaredRuleCount, rules }
}

function readDomainRules(reader: MrsReader, maxRules: number): string[] {
  if (reader.readUint8() !== 1) throw new Error('Unsupported MRS domain-set version')
  const leaves = reader.readUint64Words('domain leaves')
  const labelBitmap = reader.readUint64Words('domain label bitmap')
  const labels = reader.readBytes(reader.readUint64Length('domain labels length'))
  if (labels.byteLength > maxRules * 256) throw new Error('MRS domain trie exceeds the safety limit')

  const rawRules = decodeSuccinctTrie({
    leaves,
    labelBitmap,
    labels,
    errorPrefix: 'MRS domain trie',
    reverseBytes: true,
    maxNodes: maxRules * 256 + 1,
    maxResults: maxRules,
    maxLimitError: 'MRS rule count exceeds the safety limit',
  })
  rawRules.sort()
  const ruleSet = new Set(rawRules)
  return rawRules.filter((rule) => !ruleSet.has(`+.${rule}`))
}

function readIpCidrRules(reader: MrsReader, maxRules: number): string[] {
  if (reader.readUint8() !== 1) throw new Error('Unsupported MRS IP-set version')
  const rangeCount = reader.readUint64Length('IP range count')
  if (rangeCount > maxRules) throw new Error('MRS IP range count exceeds the safety limit')
  const rules: string[] = []
  for (let index = 0; index < rangeCount; index += 1) {
    const startBytes = reader.readBytes(16)
    const endBytes = reader.readBytes(16)
    const ipv4 = IPV4_MAPPED_PREFIX.every((byte, i) => startBytes[i] === byte)
    if (ipv4 !== IPV4_MAPPED_PREFIX.every((byte, i) => endBytes[i] === byte)) {
      throw new Error('Invalid mixed-family MRS IP range')
    }
    const start = bytesToBigInt(startBytes.subarray(ipv4 ? 12 : 0))
    const end = bytesToBigInt(endBytes.subarray(ipv4 ? 12 : 0))
    rules.push(...rangeToCidrs(start, end, ipv4 ? 32 : 128, 'Invalid MRS IP range'))
    if (rules.length > maxRules) throw new Error('MRS rule count exceeds the safety limit')
  }
  return rules
}

class MrsReader extends ByteReader {
  constructor(value: Uint8Array) {
    super(value, 'MRS')
  }

  readUint64Words(label: string): Uint8Array {
    const count = this.readUint64Length(`${label} length`)
    if (count > Math.floor(this.remaining / 8)) throw new Error(`Invalid ${label}`)
    return this.readBytes(count * 8)
  }
}
