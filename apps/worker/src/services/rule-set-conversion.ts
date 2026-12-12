import type {
  CompatibilityWarning,
  ExportFormat,
  RemoteRuleSet,
  RuleSetConversionPolicy,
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
import type { ExportData } from '../export-data'
import { mapWithConcurrency } from './async-pool'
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

type RuleSetConversionFailureCode = RuleSetConversionError['code'] | 'unexpected'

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

export async function preflightRuleSetConversions(
  data: ExportData,
  format: ExportFormat,
  options: { fetcher?: typeof fetch; kv?: KVNamespace; timeoutMs?: number; policy?: RuleSetConversionPolicy; concurrency?: number } = {},
): Promise<{
  warnings: CompatibilityWarning[]
  blockingWarnings: CompatibilityWarning[]
  blockingWarning: CompatibilityWarning | null
}> {
  if (options.policy !== 'strict') {
    return { warnings: [], blockingWarnings: [], blockingWarning: null }
  }
  const conversions = data.remoteSets
    .filter(item => item.enabled)
    .flatMap((ruleSet) => {
      const conversion = resolveRuleSetConversionSource(ruleSet, format)
      return conversion ? [{ ruleSet, conversion }] : []
    })
  const inFlightBySource = new Map<string, Promise<RuleSetConversionResult>>()
  const outcomes = await mapWithConcurrency(
    conversions,
    options.concurrency ?? 4,
    async ({ ruleSet, conversion }) => {
      try {
        const sourceKey = `${conversion.source.url}|${conversion.source.format}|${conversion.source.behavior}|${conversion.target}`
        let conversionRequest = inFlightBySource.get(sourceKey)
        if (!conversionRequest) {
          conversionRequest = getConvertedRemoteRuleSet(conversion.source, conversion.target, options)
          inFlightBySource.set(sourceKey, conversionRequest)
        }
        return { ruleSet, conversion, converted: await conversionRequest, error: false as const }
      } catch (error) {
        const errorCode: RuleSetConversionFailureCode = error instanceof RuleSetConversionError
          ? error.code
          : 'unexpected'
        return { ruleSet, conversion, error: true as const, errorCode }
      }
    },
  )
  const warnings: CompatibilityWarning[] = []
  for (const outcome of outcomes) {
    const remediation = {
      target: 'remote-rule-sets' as const,
      id: outcome.ruleSet.id,
      sourceOverrideTarget: outcome.conversion.target,
    }
    const sourceLabel = `${outcome.ruleSet.name} (${outcome.conversion.source.format})`
    const targetLabel = `${outcome.ruleSet.name} (${outcome.conversion.target})`
    if (!outcome.error) {
      if (outcome.converted.skippedRuleCount > 0) {
        const skippedTypes = formatSkippedRuleTypes(outcome.converted.skippedRuleTypes)
        warnings.push({
          code: 'remote-rule-set-conversion-partial',
          client: format,
          level: 'unsupported',
          message: `远程规则集 "${outcome.ruleSet.name}" 有 ${outcome.converted.skippedRuleCount} 条规则无法完整转换${skippedTypes ? `（${skippedTypes}）` : ''}；严格完整模式已阻止导出`,
          messageEn: `Remote rule set "${outcome.ruleSet.name}" has ${outcome.converted.skippedRuleCount} rules that cannot be converted completely${skippedTypes ? ` (${skippedTypes})` : ''}; strict completeness mode blocked the export.`,
          remediation,
          transformation: {
            resource: 'remote-rule-set',
            action: 'block',
            source: sourceLabel,
            target: targetLabel,
            convertedCount: outcome.converted.convertedRuleCount,
            skippedCount: outcome.converted.skippedRuleCount,
            reason: 'unsupported-directives',
          },
        })
      }
      continue
    }
    const failure = describeRuleSetConversionFailure(
      outcome.errorCode,
      outcome.ruleSet.name,
      outcome.conversion.target,
    )
    warnings.push({
      code: 'remote-rule-set-conversion-failed',
      client: format,
      level: 'unsupported',
      message: failure.message,
      messageEn: failure.messageEn,
      remediation,
      transformation: {
        resource: 'remote-rule-set',
        action: 'block',
        source: sourceLabel,
        target: targetLabel,
        reason: failure.reason,
      },
    })
  }
  return {
    warnings,
    blockingWarnings: warnings,
    blockingWarning: warnings[0] ?? null,
  }
}

function describeRuleSetConversionFailure(
  code: RuleSetConversionFailureCode,
  name: string,
  target: ConvertibleRuleSetTarget,
): { message: string; messageEn: string; reason: string } {
  const details: Record<RuleSetConversionFailureCode, { message: string; messageEn: string; reason: string }> = {
    download_failed: {
      message: `远程规则集 "${name}" 在转换预检时下载失败；请检查来源地址和网络状态，或为 ${target} 配置原生规则集`,
      messageEn: `Remote rule set "${name}" could not be downloaded during conversion preflight. Check the source URL and network, or configure a native ${target} rule set.`,
      reason: 'source-download-failed',
    },
    too_large: {
      message: `远程规则集 "${name}" 超过 4 MiB 安全转换上限；请精简来源，或为 ${target} 配置原生规则集`,
      messageEn: `Remote rule set "${name}" exceeds the 4 MiB safe-conversion limit. Reduce the source or configure a native ${target} rule set.`,
      reason: 'source-too-large',
    },
    invalid_content: {
      message: `远程规则集 "${name}" 的内容无法安全转换为 ${target}；请修复来源内容或改用目标客户端原生规则集`,
      messageEn: `Remote rule set "${name}" content cannot be converted safely to ${target}. Repair the source content or use a native rule set for the target client.`,
      reason: 'source-invalid-content',
    },
    unexpected: {
      message: `远程规则集 "${name}" 无法安全转换为 ${target}；请重试或改用目标客户端原生规则集`,
      messageEn: `Remote rule set "${name}" cannot be converted safely to ${target}. Retry or use a native rule set for the target client.`,
      reason: 'conversion-unexpected-failure',
    },
  }
  return details[code]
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

function formatSkippedRuleTypes(counts: Record<string, number>): string {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([type, count]) => `${type} × ${count}`)
    .join(', ')
}
