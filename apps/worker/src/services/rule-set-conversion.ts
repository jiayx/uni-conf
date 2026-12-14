import type {
  ExportFormat,
  RemoteRuleSet,
  RuleSetFormat,
} from '@uni-conf/types'
import {
  convertRuleSetContent,
  type ConvertibleRuleSetTarget,
  type RuleSetConversionResult,
} from '@uni-conf/rule-set'
import {
  getRuleSetConversionTargetFormat,
  isPlainRecord,
  isRuleSetFormatCompatible,
  resolveRemoteRuleSetForExport,
} from '@uni-conf/shared'
import { buildPrivateCacheKey } from './crypto-utils'
import { readResponseBytesLimited, ResponseTooLargeError, safeRemoteFetch } from './safe-remote-fetch'

export class RuleSetConversionError extends Error {
  constructor(
    public readonly code: 'download_failed' | 'too_large' | 'invalid_content',
    message: string,
  ) {
    super(message)
    this.name = 'RuleSetConversionError'
  }
}

const MAX_CONVERTIBLE_RULE_SET_BYTES = 4 * 1024 * 1024

type RuleSetFetchOptions = { fetcher?: typeof fetch; timeoutMs?: number }

export function resolveRuleSetConversionSource(
  ruleSet: RemoteRuleSet,
  exportFormat: ExportFormat,
): { source: RemoteRuleSet; target: ConvertibleRuleSetTarget } | null {
  const resolved = resolveRemoteRuleSetForExport(ruleSet, exportFormat)
  if (!resolved || isRuleSetFormatCompatible(exportFormat, resolved.format)) return null
  const target = getRuleSetConversionTargetFormat(resolved.format, exportFormat)
  if (!target) return null
  return {
    source: { ...ruleSet, url: resolved.url, format: resolved.format as RuleSetFormat },
    target,
  }
}

export async function getConvertedRemoteRuleSet(
  source: RemoteRuleSet,
  target: ConvertibleRuleSetTarget,
  options: RuleSetFetchOptions & { kv?: KVNamespace; bypassCache?: boolean } = {},
): Promise<RuleSetConversionResult> {
  const cacheKey = await buildPrivateCacheKey(
    'converted-rule-set',
    11,
    `${source.url}|${source.format}|${source.behavior}|${target}`,
  )
  const cached = options.bypassCache ? null : await options.kv?.get(cacheKey)
  if (cached) {
    const parsed = parseCachedConversionResult(cached)
    if (parsed) return parsed
  }

  const content = await fetchRemoteRuleSetContent(source, options)
  const result = convertRemoteRuleSetContent(source, target, content)
  await options.kv?.put(cacheKey, JSON.stringify(result), {
    expirationTtl: Math.min(Math.max(source.updateInterval * 3600, 300), 86400),
  })
  return result
}

async function fetchRemoteRuleSetContent(
  source: Pick<RemoteRuleSet, 'url'>,
  options: RuleSetFetchOptions = {},
): Promise<Uint8Array> {
  let response: Response
  try {
    response = await safeRemoteFetch(options.fetcher ?? fetch, source.url, {
      headers: { Accept: 'application/json, text/yaml, text/plain, */*', 'User-Agent': 'UniConf/1.0' },
    }, { timeoutMs: options.timeoutMs ?? 10_000 })
  } catch {
    throw new RuleSetConversionError('download_failed', 'Rule set download failed')
  }
  if (!response.ok) {
    throw new RuleSetConversionError('download_failed', `Upstream rule set returned HTTP ${response.status}`)
  }

  try {
    return await readResponseBytesLimited(response, MAX_CONVERTIBLE_RULE_SET_BYTES, 'Rule set is too large to convert')
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      throw new RuleSetConversionError('too_large', error.message)
    }
    throw new RuleSetConversionError('invalid_content', 'Rule set is not valid UTF-8 text')
  }
}

function convertRemoteRuleSetContent(
  source: RemoteRuleSet,
  target: ConvertibleRuleSetTarget,
  content: Uint8Array,
): RuleSetConversionResult {
  try {
    return convertRuleSetContent(source, target, content)
  } catch {
    throw new RuleSetConversionError('invalid_content', 'Rule set cannot be converted without changing its meaning')
  }
}

function parseCachedConversionResult(value: string): RuleSetConversionResult | null {
  try {
    const parsed = JSON.parse(value) as Partial<RuleSetConversionResult>
    if (
      typeof parsed.content !== 'string'
      || parsed.content.length === 0
      || typeof parsed.contentType !== 'string'
      || !isNonNegativeInteger(parsed.convertedRuleCount)
      || parsed.convertedRuleCount === 0
      || !isNonNegativeInteger(parsed.skippedRuleCount)
      || !isPlainRecord(parsed.skippedRuleTypes)
      || !Object.values(parsed.skippedRuleTypes).every(isNonNegativeInteger)
    ) return null
    return parsed as RuleSetConversionResult
  } catch {
    return null
  }
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}
