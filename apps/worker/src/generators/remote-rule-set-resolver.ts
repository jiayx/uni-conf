import {
  getRuleSetConversionTargetFormat,
  isRuleSetFormatCompatible,
  resolveRemoteRuleSetForExport as resolveSharedRemoteRuleSetForExport,
} from '@uni-conf/shared'
import type { ExportFormat, RemoteRuleSet } from '@uni-conf/types'
import { type Row, ruleDownloadUrl, safeJsonRecord } from './common'

function resolveRemoteRuleSetInternal(
  id: string,
  input: Parameters<typeof resolveSharedRemoteRuleSetForExport>[0],
  exportFormat: ExportFormat,
  conversionBaseUrl?: string,
): { url: string; format: RemoteRuleSet['format']; converted?: boolean } | null {
  const resolved = resolveSharedRemoteRuleSetForExport(input, exportFormat)
  if (!resolved) return null
  if (isRuleSetFormatCompatible(exportFormat, resolved.format)) {
    return { url: ruleDownloadUrl(resolved.url), format: resolved.format as RemoteRuleSet['format'] }
  }
  const target = getRuleSetConversionTargetFormat(resolved.format, exportFormat)
  if (conversionBaseUrl && target) {
    const filename = target === 'singbox' ? 'singbox.json'
      : target === 'mihomo' ? 'mihomo.yaml'
        : target === 'egern' ? 'egern.yaml'
          : `${target}.list`
    const base = `${conversionBaseUrl}/${encodeURIComponent(id)}/${filename}`
    const url = target === 'mihomo' && exportFormat !== 'mihomo'
      ? `${base}?for=${encodeURIComponent(exportFormat)}`
      : base
    return { url, format: target, converted: true }
  }
  return { url: ruleDownloadUrl(resolved.url), format: resolved.format as RemoteRuleSet['format'] }
}

export function resolveRemoteRuleSetForExport(
  ruleSet: RemoteRuleSet,
  exportFormat: ExportFormat,
  conversionBaseUrl?: string,
): { url: string; format: RemoteRuleSet['format']; converted?: boolean } | null {
  return resolveRemoteRuleSetInternal(ruleSet.id, ruleSet, exportFormat, conversionBaseUrl)
}

export function resolveRemoteRuleSetRowForExport(
  ruleSet: Row,
  exportFormat: ExportFormat,
  conversionBaseUrl?: string,
): { url: string; format: string; converted?: boolean } | null {
  return resolveRemoteRuleSetInternal(
    String(ruleSet.id ?? ''),
    {
      url: String(ruleSet.url ?? ''),
      format: String(ruleSet.format ?? ''),
      presetSource: String(ruleSet.preset_source ?? '') || null,
      presetId: String(ruleSet.preset_id ?? '') || null,
      sourceOverrides: safeJsonRecord(ruleSet.source_overrides) as RemoteRuleSet['sourceOverrides'],
    },
    exportFormat,
    conversionBaseUrl,
  )
}
