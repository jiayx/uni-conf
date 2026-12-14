import {
  getExportClientCapabilities,
  getExportSubscriptionFilename,
  serializeExportCapabilityProfile,
} from '@uni-conf/shared'
import type {
  AppSettings,
  CompatibilityWarning,
  ExportConfig,
  ExportFormat,
  ProxySource,
} from '@uni-conf/types'
import { buildExportData, type ExportData } from '../export-data'
import { renderExportData, type RenderedExport } from '../generators/export-renderer'
import { getAppSettings } from './app-settings'
import { buildContentEtag, requestMatchesEtag } from './crypto-utils'
import { findBlockingExportWarning } from './export-validation'
import { exportNeedsInlineManagedRealIpDomains, getManagedRealIpDomains } from './managed-dns-resources'

export async function buildExportRenderOptions(
  requestUrl: string,
  token: string,
  format: ExportFormat,
  settings: AppSettings,
  kv?: KVNamespace,
) {
  return {
    dnsPolicy: getExportClientCapabilities(format).dns.engine === 'none'
      ? undefined
      : { additionalRealIpDomains: settings.dnsRealIpDomains },
    managedRealIpDomains: exportNeedsInlineManagedRealIpDomains(format)
      ? await getManagedRealIpDomains(kv)
      : undefined,
    ruleSetConversionBaseUrl: `${new URL(requestUrl).origin}/sub/${encodeURIComponent(token)}/rules`,
  }
}

export type ExportDeliveryOutcome =
  | {
      ok: true
      rendered: RenderedExport
      filename: string
      etag: string
      exportData: ExportData
    }
  | {
      ok: false
      code: 'export_not_ready' | 'export_format_invalid'
      status: 400 | 409
      message: string
      warnings?: CompatibilityWarning[]
      sources: ProxySource[]
    }

export async function prepareExportDelivery(params: {
  db: D1Database
  kv?: KVNamespace
  requestUrl: string
  config: ExportConfig
  format: ExportFormat
  workspaceId: string
}): Promise<ExportDeliveryOutcome> {
  const { db, kv, requestUrl, config, format, workspaceId } = params
  const settings = await getAppSettings(db, workspaceId)
  const exportData = await buildExportData(db, config, format, workspaceId)
  const blockingWarning = findBlockingExportWarning(exportData, format)
  if (blockingWarning) {
    return {
      ok: false,
      code: 'export_not_ready',
      status: 409,
      message: blockingWarning.message,
      warnings: [blockingWarning],
      sources: exportData.sources,
    }
  }
  const rendered = renderExportData(
    exportData,
    format,
    await buildExportRenderOptions(requestUrl, config.token, format, settings, kv),
  )
  if (!rendered) {
    return {
      ok: false,
      code: 'export_format_invalid',
      status: 400,
      message: `Unsupported format: ${format}`,
      sources: exportData.sources,
    }
  }
  const filename = getExportSubscriptionFilename(format)
  const etag = await buildContentEtag(rendered.content)
  return { ok: true, rendered, filename, etag, exportData }
}

export function buildExportDeliveryResponse(
  request: Request,
  format: ExportFormat,
  delivery: Extract<ExportDeliveryOutcome, { ok: true }>,
  cacheControl: string,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = {
    'Content-Type': delivery.rendered.contentType,
    'Content-Disposition': `attachment; filename="${delivery.filename}"`,
    'Cache-Control': cacheControl,
    ETag: delivery.etag,
    ...extraHeaders,
    'X-UniConf-Capability-Profile': serializeExportCapabilityProfile(format),
  }
  if (requestMatchesEtag(request, delivery.etag)) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(delivery.rendered.content, { headers })
}
