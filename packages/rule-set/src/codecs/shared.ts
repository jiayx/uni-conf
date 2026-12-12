export const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

export function decompressStreamLimited(
  compressed: Uint8Array,
  maxBytes: number,
  label: string,
  streamLabel: string,
  createDecompressor: (onData: (chunk: Uint8Array, final?: boolean) => void) => { push(data: Uint8Array, final?: boolean): void },
): Uint8Array {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error(`Invalid ${label ? `${label} ` : ''}decompressed size limit`)
  }
  const chunks: Uint8Array[] = []
  let total = 0
  let completed = false
  const decompressor = createDecompressor((chunk, final) => {
    total += chunk.byteLength
    if (total > maxBytes) throw new Error(`Decompressed ${label || 'MRS'} exceeds the safety limit`)
    chunks.push(chunk)
    completed ||= Boolean(final)
  })
  decompressor.push(compressed, true)
  if (!completed) throw new Error(`Incomplete ${streamLabel} stream`)

  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

export function decodeSuccinctTrie(options: {
  leaves: Uint8Array
  labelBitmap: Uint8Array
  labels: Uint8Array
  errorPrefix: string
  reverseBytes?: boolean
  maxNodes?: number
  maxResults?: number
  maxLimitError?: string
}): string[] {
  const { leaves, labelBitmap, labels, errorPrefix, reverseBytes, maxNodes, maxResults, maxLimitError } = options
  const children: Array<Array<{ label: number; nodeId: number }>> = []
  let bitmapIndex = 0
  let labelIndex = 0
  let nextNodeId = 1
  for (let nodeId = 0; nodeId < nextNodeId; nodeId += 1) {
    const nodeChildren: Array<{ label: number; nodeId: number }> = []
    while (!getWordBit(labelBitmap, bitmapIndex, errorPrefix)) {
      if (labelIndex >= labels.byteLength) throw new Error(`Invalid ${errorPrefix} labels`)
      nodeChildren.push({ label: labels[labelIndex]!, nodeId: nextNodeId })
      labelIndex += 1
      nextNodeId += 1
      bitmapIndex += 1
    }
    bitmapIndex += 1
    children.push(nodeChildren)
    if (maxNodes !== undefined && nextNodeId > maxNodes) {
      throw new Error(maxLimitError ?? `${errorPrefix} exceeds the safety limit`)
    }
  }
  if (labelIndex !== labels.byteLength) throw new Error(`Invalid ${errorPrefix} bitmap`)

  const results: string[] = []
  const path: number[] = []
  const visit = (nodeId: number): void => {
    if (getWordBit(leaves, nodeId, errorPrefix)) {
      const bytes = Uint8Array.from(path)
      if (reverseBytes) bytes.reverse()
      results.push(UTF8_DECODER.decode(bytes))
      if (maxResults !== undefined && results.length > maxResults) {
        throw new Error(maxLimitError ?? `${errorPrefix} exceeds the safety limit`)
      }
    }
    for (const child of children[nodeId] ?? []) {
      path.push(child.label)
      visit(child.nodeId)
      path.pop()
    }
  }
  visit(0)
  return results
}

export function rangeToCidrs(startValue: bigint, end: bigint, width: 32 | 128, errorMessage: string): string[] {
  if (startValue > end) throw new Error(errorMessage)
  const result: string[] = []
  let start = startValue
  while (start <= end) {
    let alignmentBits: number = width
    if (start !== 0n) {
      let tz = 0
      let v = start
      while ((v & 1n) === 0n) { tz += 1; v >>= 1n }
      alignmentBits = Math.min(tz, width)
    }
    let capacityBits = -1
    for (let v = end - start + 1n; v > 0n; v >>= 1n) capacityBits += 1
    const hostBits = Math.min(alignmentBits, capacityBits)
    result.push(`${formatIp(start, width)}/${width - hostBits}`)
    start += 1n << BigInt(hostBits)
  }
  return result
}

export function formatIp(value: bigint, width: 32 | 128): string {
  if (width === 32) {
    return [24n, 16n, 8n, 0n].map((shift) => Number((value >> shift) & 0xffn)).join('.')
  }
  const groups = Array.from({ length: 8 }, (_, index) => Number((value >> BigInt((7 - index) * 16)) & 0xffffn))
  let bestStart = -1
  let bestLength = 0
  for (let index = 0; index < groups.length;) {
    if (groups[index] !== 0) { index += 1; continue }
    let end = index
    while (end < groups.length && groups[end] === 0) end += 1
    if (end - index > bestLength && end - index >= 2) {
      bestStart = index
      bestLength = end - index
    }
    index = end
  }
  if (bestStart < 0) return groups.map((group) => group.toString(16)).join(':')
  const before = groups.slice(0, bestStart).map((group) => group.toString(16)).join(':')
  const after = groups.slice(bestStart + bestLength).map((group) => group.toString(16)).join(':')
  return `${before}::${after}`
}

export function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n
  for (const byte of bytes) value = (value << 8n) | BigInt(byte)
  return value
}

export function getWordBit(words: Uint8Array, bitIndex: number, errorPrefix: string): boolean {
  const byteIndex = Math.floor(bitIndex / 64) * 8 + 7 - Math.floor((bitIndex % 64) / 8)
  if (byteIndex >= words.byteLength) throw new Error(`Invalid ${errorPrefix} bitmap`)
  return (words[byteIndex]! & (1 << (bitIndex % 8))) !== 0
}

export class ByteReader {
  protected offset = 0
  protected readonly value: Uint8Array
  private readonly label: string

  constructor(value: Uint8Array, label: string) {
    this.value = value
    this.label = label
  }

  get done(): boolean {
    return this.offset === this.value.byteLength
  }

  protected get remaining(): number {
    return this.value.byteLength - this.offset
  }

  readUint8(): number {
    return this.readBytes(1)[0]!
  }

  readBytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0) throw new Error(`Invalid ${this.label} length`)
    if (length > this.remaining) throw new Error(`Unexpected end of ${this.label} data`)
    const result = this.value.subarray(this.offset, this.offset + length)
    this.offset += length
    return result
  }

  readUint64Length(label: string): number {
    const value = bytesToBigInt(this.readBytes(8))
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`Invalid ${label}`)
    return Number(value)
  }
}
