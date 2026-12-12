import { Hono } from 'hono'
import { html } from 'hono/html'
import { buildExportData, getEnabledExportConfigByToken } from '../export-data'
import { getAppSettings } from '../services/app-settings'
import type { Env } from '../types'
import {
  getExportFormatFromSubscriptionFilename,
  getExportSubscriptionFilename,
  EXPORT_FORMAT_FILENAMES,
  isFullConfigExportFormat,
  serializeExportCapabilityProfile,
} from '@uni-conf/shared'
import type { ExportFormat, ProxySource } from '@uni-conf/types'
import {
  getConvertedRemoteRuleSet,
  resolveRuleSetConversionSource,
  RuleSetConversionError,
} from '../services/rule-set-conversion'
import {
  buildExportDeliveryResponse,
  prepareExportDelivery,
  resolveExportRuleSetConversionPolicy,
} from '../services/export-delivery'
import { DEFAULT_WORKSPACE_ID, defaultExportConfigId } from '../services/workspaces'

export const subscriptionRouter = new Hono<{ Bindings: Env }>()

const NO_STORE_CACHE = 'no-cache, no-store, must-revalidate'
const CONVERSION_TARGETS: Record<string, 'singbox' | 'mihomo' | 'egern' | 'surge' | 'loon' | 'shadowrocket' | 'quantumultx'> = {
  'singbox.json': 'singbox',
  'mihomo.yaml': 'mihomo',
  'egern.yaml': 'egern',
  'surge.list': 'surge',
  'loon.list': 'loon',
  'shadowrocket.list': 'shadowrocket',
  'quantumultx.list': 'quantumultx',
}

subscriptionRouter.get('/sub/:token/rules/:ruleSetId/:filename', async (c) => {
  const token = c.req.param('token')
  const target = CONVERSION_TARGETS[c.req.param('filename')] ?? null
  if (!target) return plainTextError('Unknown conversion target', 400, 'conversion_target_invalid')

  const config = await getEnabledExportConfigByToken(c.env.DB, token)
  if (!config) return plainTextError('Subscription not found or disabled', 404, 'subscription_unavailable')
  const workspaceId = config.workspaceId ?? DEFAULT_WORKSPACE_ID
  const settings = await getAppSettings(c.env.DB, workspaceId)
  const conversionPolicy = resolveExportRuleSetConversionPolicy(config, settings.ruleSetConversionPolicy)
  const requestedExportFormat = c.req.query('for')
  const exportFormat =
    requestedExportFormat === undefined
      ? target
      : isFullConfigExportFormat(requestedExportFormat)
        ? requestedExportFormat
        : null
  if (!exportFormat) {
    return plainTextError('Unknown export format context', 400, 'conversion_export_format_invalid')
  }
  if (config.id !== defaultExportConfigId(workspaceId) && config.format !== exportFormat) {
    return plainTextError('Export profile does not support this format', 404, 'subscription_format_mismatch')
  }
  const exportData = await buildExportData(c.env.DB, config, exportFormat, workspaceId)
  const ruleSet = exportData.remoteSets.find(item => item.id === c.req.param('ruleSetId') && item.enabled)
  if (!ruleSet) {
    return plainTextError('Rule set is not included in this subscription', 404, 'rule_set_out_of_scope')
  }
  const conversion = resolveRuleSetConversionSource(ruleSet, exportFormat)
  if (!conversion || conversion.target !== target) {
    return plainTextError('Rule set does not require this conversion target', 422, 'conversion_not_required')
  }

  try {
    const result = await getConvertedRemoteRuleSet(conversion.source, target, { kv: c.env.KV })
    if (conversionPolicy === 'strict' && result.skippedRuleCount > 0) {
      return plainTextError(
        `Strict completeness mode rejected ${result.skippedRuleCount} unconverted rule${result.skippedRuleCount === 1 ? '' : 's'}`,
        409,
        'conversion_incomplete',
      )
    }
    return new Response(result.content, {
      headers: {
        'Content-Type': result.contentType,
        'Cache-Control': NO_STORE_CACHE,
        'X-UniConf-Converted-Rules': String(result.convertedRuleCount),
        'X-UniConf-Skipped-Rules': String(result.skippedRuleCount),
        'X-UniConf-Skipped-Rule-Types': serializeSkippedRuleTypes(result.skippedRuleTypes),
        'X-UniConf-Capability-Profile': serializeExportCapabilityProfile(exportFormat),
      },
    })
  } catch (error) {
    if (error instanceof RuleSetConversionError && error.code === 'too_large') {
      return plainTextError(error.message, 413, 'conversion_source_too_large')
    }
    if (error instanceof RuleSetConversionError && error.code === 'download_failed') {
      return plainTextError(error.message, 502, 'conversion_upstream_unavailable')
    }
    return plainTextError('Rule set cannot be converted without changing its meaning', 422, 'conversion_invalid_content')
  }
})

subscriptionRouter.use('/sub/:token', async (c, next) => {
  await next()
  c.res.headers.set('Vary', 'User-Agent, Accept')
  c.res.headers.set('Cache-Control', NO_STORE_CACHE)
})

subscriptionRouter.get('/sub/:token/:filename?', async (c) => {
  const token = c.req.param('token')
  const requestedFilename = c.req.param('filename')
  const mode = c.req.query('mode') ?? 'config'
  const requestedFormat = c.req.query('format')
  let format: ExportFormat | null
  if (requestedFilename) {
    format = getExportFormatFromSubscriptionFilename(requestedFilename)
  } else if (mode === 'nodes') {
    format = requestedFormat === undefined ? 'nodes_base64'
      : requestedFormat === 'nodes_base64' || requestedFormat === 'nodes_raw' ? requestedFormat : null
  } else if (mode === 'config') {
    format = requestedFormat === undefined
      ? detectSubscriptionFormat(c.req.header('User-Agent') ?? '')
      : isFullConfigExportFormat(requestedFormat) ? requestedFormat : null
  } else {
    format = null
  }
  const needsSelection = !requestedFilename && mode === 'config' && requestedFormat === undefined && !format
  if (!format && !needsSelection) {
    return plainTextError('Invalid subscription format or mode', 400, 'subscription_format_invalid')
  }

  const config = await getEnabledExportConfigByToken(c.env.DB, token)
  if (!config) return plainTextError('Subscription not found or disabled', 404, 'subscription_unavailable')
  const workspaceId = config.workspaceId ?? DEFAULT_WORKSPACE_ID

  if (!format) {
    if (!c.req.header('Accept')?.includes('text/html')) {
      return plainTextError(
        'Cannot identify client. Specify ?format=mihomo (or another client), or ?mode=nodes for a node subscription.',
        400,
        'subscription_client_unknown',
      )
    }
    const formats = (Object.keys(EXPORT_FORMAT_FILENAMES) as ExportFormat[])
      .filter(value => config.id === defaultExportConfigId(workspaceId) || value === config.format)
    c.header('Referrer-Policy', 'no-referrer')
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
    return c.html(html`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1"><title>UniConf · 选择订阅格式</title>
      <style>body{font:16px system-ui;max-width:36rem;margin:3rem auto;padding:0 1rem;line-height:1.6;color-scheme:light dark}li{margin:1rem 0}a{color:inherit}</style></head>
      <body><h1>选择订阅格式</h1><p>通用链接默认根据客户端导出完整配置。浏览器无法识别客户端，请选择格式；仅订阅节点请选择节点订阅。</p>
      <ul>${formats.map(value => html`<li><a href="?${isFullConfigExportFormat(value) ? '' : 'mode=nodes&'}format=${value}">${getExportSubscriptionFilename(value)}</a></li>`)}</ul>
      <p>订阅链接包含访问令牌，请勿分享给他人。</p></body></html>`)
  }

  const filename = getExportSubscriptionFilename(format)
  if (config.id !== defaultExportConfigId(workspaceId) && config.format !== format) {
    return plainTextError('Subscription format does not match this export profile', 404, 'subscription_format_mismatch')
  }

  const delivery = await prepareExportDelivery({
    db: c.env.DB,
    kv: c.env.KV,
    requestUrl: c.req.url,
    config,
    format,
    workspaceId,
  })
  if (!delivery.ok) {
    if (delivery.code === 'export_format_invalid') {
      return plainTextError(`Unknown format: ${filename}`, 400, 'subscription_format_invalid')
    }
    const message = delivery.code === 'artifact_invalid'
      ? 'Generated subscription failed structural validation'
      : delivery.message
    return plainTextError(message, delivery.status, delivery.code, subscriptionUserInfoHeaders(delivery.sources))
  }

  return buildExportDeliveryResponse(
    c.req.raw,
    format,
    delivery,
    NO_STORE_CACHE,
    subscriptionUserInfoHeaders(delivery.exportData.sources),
  )
})

export function buildSubscriptionUserInfoHeader(sources: ProxySource[]): string | undefined {
  let upload = 0, download = 0, total = 0
  let expire: number | undefined
  let hasUpload = false, hasDownload = false, hasTotal = false
  for (const source of sources) {
    if (source.uploadBytes !== undefined) { upload += source.uploadBytes; hasUpload = true }
    if (source.downloadBytes !== undefined) { download += source.downloadBytes; hasDownload = true }
    if (source.totalBytes !== undefined) { total += source.totalBytes; hasTotal = true }
    if (source.expireTime !== undefined) {
      expire = expire === undefined ? source.expireTime : Math.min(expire, source.expireTime)
    }
  }
  const fields = [
    ...(hasUpload ? [`upload=${upload}`] : []),
    ...(hasDownload ? [`download=${download}`] : []),
    ...(hasTotal ? [`total=${total}`] : []),
    ...(expire !== undefined ? [`expire=${expire}`] : []),
  ]
  return fields.length > 0 ? fields.join('; ') : undefined
}

function subscriptionUserInfoHeaders(sources: ProxySource[]): Record<string, string> {
  const value = buildSubscriptionUserInfoHeader(sources)
  return value ? { 'Subscription-Userinfo': value } : {}
}

function plainTextError(
  message: string,
  status: 400 | 404 | 409 | 413 | 422 | 500 | 502,
  code: string,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(`# ${message}\n`, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': NO_STORE_CACHE,
      'X-UniConf-Error-Code': code,
      ...extraHeaders,
    },
  })
}

function serializeSkippedRuleTypes(counts: Record<string, number>): string {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([type, count]) => `${type}=${count}`)
    .join(',')
}

const CLIENT_UA_PATTERNS: readonly [RegExp, ExportFormat][] = [
  [/\bstash\b/i, 'stash'],
  [/\begern\b/i, 'egern'],
  [/\bshadowrocket\b/i, 'shadowrocket'],
  [/\bquantumult(?:[\s_-]|%20)*x\b/i, 'quantumultx'],
  [/\bsurge\b/i, 'surge'],
  [/\bloon\b/i, 'loon'],
  [/\bsing[- ]?box\b/i, 'singbox'],
  [/\b(?:mihomo|clash(?:[ ._-]?meta)?)\b/i, 'mihomo'],
]

function detectSubscriptionFormat(userAgent: string): ExportFormat | null {
  return CLIENT_UA_PATTERNS.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null
}
