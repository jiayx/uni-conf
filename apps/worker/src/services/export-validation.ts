import type { CompatibilityWarning, ExportFormat } from '@uni-conf/types'
import {
  getExportClientCapabilities,
  getRuleNoResolveHandling,
  getRuleSetConversionTargetFormat,
  isEgernTransportSupported,
  isLoonTransportSupported,
  isNodeProtocolSupportedByExport,
  isRuleSetFormatCompatible,
  readNodeNetworkOptions,
  resolveRuleForExport,
  SINGBOX_NETWORK_PROTOCOLS,
  validateAndNormalizeRulePayload,
} from '@uni-conf/shared'
import type { ExportData } from '../export-data'
import { nodeToSubscriptionUri } from '../generators/node-subscription'
import { resolveRemoteRuleSetForExport } from '../generators/remote-rule-set-resolver'
import { isSafeRemoteHttpUrl } from './safe-remote-fetch'

function makeWarning(
  client: ExportFormat,
  level: CompatibilityWarning['level'],
  message: string,
  messageEn: string,
  extra: Partial<CompatibilityWarning> = {},
): CompatibilityWarning {
  return { client, level, message, messageEn, ...extra }
}

const isNodeOnlyExportFormat = (format: ExportFormat) =>
  getExportClientCapabilities(format).outputKind === 'node-subscription'

const formatRuleDiagnostic = (type: string, payload: string) => (payload ? `${type},${payload}` : type)

const groupRemediation = (group: ExportData['groups'][number]): NonNullable<CompatibilityWarning['remediation']> =>
  group.isBuiltin ? { target: 'groups' } : { target: 'groups', id: group.id }

const nodeRemediation = (node: { id?: string; isManual?: boolean; sourceId?: string }): NonNullable<CompatibilityWarning['remediation']> =>
  !node.isManual && node.sourceId ? { target: 'sources', id: node.sourceId } : { target: 'nodes', ...(node.id ? { id: node.id } : {}) }

export function resolveExportWarnings(
  data: ExportData,
  format: ExportFormat,
  options: { showCompatibilityWarnings: boolean },
): CompatibilityWarning[] {
  const readiness = validateExportReadiness(data, format)
  return options.showCompatibilityWarnings ? [...readiness, ...validateExportCompatibility(data, format)] : readiness
}

function validateExportReadiness(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  const base = [...validateSources(data, format), ...validateNodes(data, format)]
  return isNodeOnlyExportFormat(format)
    ? base
    : [
        ...base,
        ...validateGroups(data, format),
        ...validateRulesReadiness(data, format),
        ...validateRemoteRuleSetsReadiness(data, format),
      ]
}

export const findEmptyNodeExportWarning = (data: ExportData, format: ExportFormat): CompatibilityWarning | null =>
  data.nodes.length === 0 ? emptyNodeExportWarning(format) : null

export function findBlockingNodeExportWarning(data: ExportData, format: ExportFormat): CompatibilityWarning | null {
  return findEmptyNodeExportWarning(data, format)
    ?? (hasRenderableNode(data, format) ? null : noSupportedNodeExportWarning(format))
}

export function findBlockingExportWarning(data: ExportData, format: ExportFormat): CompatibilityWarning | null {
  const nodeWarning = findBlockingNodeExportWarning(data, format)
  if (nodeWarning || isNodeOnlyExportFormat(format)) return nodeWarning
  return [
    ...validateGroups(data, format),
    ...validateRulesReadiness(data, format),
    ...validateRemoteRuleSetsReadiness(data, format),
  ].find(w => w.level === 'unsupported') ?? null
}

function validateExportCompatibility(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  if (isNodeOnlyExportFormat(format)) return validateNodeCompatibility(data, format)
  return [
    ...validateNodeCompatibility(data, format),
    ...validateRuleCompatibility(data, format),
    ...validateRemoteRuleSetCompatibility(data, format),
  ]
}

function validateSources(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  const warnings: CompatibilityWarning[] = []
  for (const source of data.sources) {
    if (source.lastRefreshError) {
      warnings.push(makeWarning(
        format, 'unsupported',
        `订阅源 "${source.name}" 最近刷新失败：${source.lastRefreshError}`,
        `Source "${source.name}" failed during the latest refresh: ${source.lastRefreshError}`,
        { remediation: { target: 'sources', id: source.id } },
      ))
    } else if (!source.lastUpdated && source.nodeCount === 0) {
      warnings.push(makeWarning(
        format, 'partial',
        `订阅源 "${source.name}" 尚未成功刷新，当前导出不会包含这个来源的节点`,
        `Source "${source.name}" has not refreshed successfully yet, so this export will not include nodes from it.`,
        { remediation: { target: 'sources', id: source.id } },
      ))
    }
  }
  return warnings
}

function validateNodes(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  if (data.nodes.length === 0) return [emptyNodeExportWarning(format)]
  const warnings: CompatibilityWarning[] = []
  if (!hasRenderableNode(data, format)) warnings.push(noSupportedNodeExportWarning(format))

  const counts = new Map<string, number>()
  for (const node of data.nodes) counts.set(node.name, (counts.get(node.name) ?? 0) + 1)
  for (const [name, count] of counts) {
    if (count > 1) {
      warnings.push(makeWarning(
        format, 'partial',
        `节点名称 "${name}" 重复 ${count} 次，目标客户端可能只保留其中一个`,
        `Node name "${name}" appears ${count} times. The target client may only keep one of them.`,
        { remediation: { target: 'nodes' } },
      ))
    }
  }
  return warnings
}

const emptyNodeExportWarning = (format: ExportFormat) => makeWarning(
  format, 'unsupported',
  '没有可导出的节点，请先刷新订阅或检查节点过滤条件',
  'No nodes are available for export. Refresh subscriptions or check node filters.',
  { remediation: { target: 'sources' } },
)

const noSupportedNodeExportWarning = (format: ExportFormat) => makeWarning(
  format, 'unsupported',
  `没有可导出到 ${format} 的节点，当前节点协议均不受该客户端导出器支持`,
  `No nodes can be exported to ${format}. All current node protocols are unsupported by this exporter.`,
  { remediation: { target: 'nodes' } },
)

function validateGroups(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  const groupIds = new Set(data.groups.map(g => g.id))
  const nodeNames = new Set(data.nodes.filter(n => isNodeRenderableForFormat(n, format)).map(n => n.name))
  const warnings: CompatibilityWarning[] = []

  for (const group of data.groups) {
    const remediation = groupRemediation(group)
    for (const childId of group.groupIds) {
      if (!groupIds.has(childId)) {
        warnings.push(makeWarning(
          format, 'unsupported',
          `策略组 "${group.name}" 引用了不存在或未导出的策略组 ${childId}`,
          `Policy group "${group.name}" references a missing or non-exported group ${childId}.`,
          { groupId: group.id, remediation },
        ))
      }
    }
    for (const collectionId of group.collectionIds) {
      const memberNames = data.collectionNodeNames[collectionId] ?? []
      if (memberNames.length === 0) {
        warnings.push(makeWarning(
          format, 'partial',
          `策略组 "${group.name}" 绑定的节点组 ${collectionId} 没有可导出的节点，导出时会回退到 DIRECT`,
          `Policy group "${group.name}" uses node group ${collectionId}, but it has no exportable nodes. The export will fall back to DIRECT.`,
          { groupId: group.id, remediation },
        ))
        continue
      }
      for (const nodeName of memberNames) {
        if (!nodeNames.has(nodeName)) {
          warnings.push(makeWarning(
            format, 'unsupported',
            `策略组 "${group.name}" 引用了不存在或未导出的节点 "${nodeName}"`,
            `Policy group "${group.name}" references missing or non-exported node "${nodeName}".`,
            { groupId: group.id, remediation },
          ))
        }
      }
    }
  }
  return warnings
}

function validateNodeCompatibility(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  const networkWarnings = validateNodeNetworkOptions(data, format)
  if (isNodeOnlyExportFormat(format)) {
    const subWarnings = data.nodeRows
      .filter(row => nodeToSubscriptionUri(row) === null)
      .map(row => {
        const id = String(row.id ?? '')
        const name = String(row.name ?? (id || 'Unknown'))
        const protocol = String(row.protocol ?? 'unknown')
        return makeWarning(
          format, 'partial',
          `节点 "${name}" 使用的协议 ${protocol} 无法转换为订阅 URI，导出时会跳过`,
          `Node "${name}" uses protocol ${protocol}, which cannot be converted to a subscription URI and will be skipped.`,
          { nodeId: id || undefined, remediation: nodeRemediation({ id, isManual: Boolean(row.is_manual), sourceId: String(row.source_id ?? '') }) },
        )
      })
    return [...subWarnings, ...networkWarnings]
  }

  const warnings: CompatibilityWarning[] = [...networkWarnings]
  for (const node of data.nodes) {
    if (isNodeRenderableForFormat(node, format)) continue
    const transportClient = format === 'loon' && isNodeProtocolSupportedByExport(node.protocol, format) && !isLoonTransportSupported(node.parsedConfig.network)
      ? 'Loon'
      : format === 'egern' && isNodeProtocolSupportedByExport(node.protocol, format) && !isEgernTransportSupported(node.protocol, node.parsedConfig.network)
        ? 'Egern'
        : null
    if (transportClient) {
      const transport = node.parsedConfig.network ?? 'unknown'
      warnings.push(makeWarning(
        format, 'partial',
        `节点 "${node.name}" 使用的 ${node.protocol} 传输层 ${transport} 无法安全导出到 ${transportClient}，导出时会跳过`,
        `Node "${node.name}" uses the ${transport} transport for ${node.protocol}, which cannot be safely exported to ${transportClient} and will be skipped.`,
        { nodeId: node.id, remediation: nodeRemediation(node) },
      ))
    } else {
      warnings.push(makeWarning(
        format, 'partial',
        `节点 "${node.name}" 使用的协议 ${node.protocol} 暂不支持导出到 ${format}，导出时会跳过`,
        `Node "${node.name}" uses protocol ${node.protocol}, which is not currently supported by the ${format} exporter and will be skipped.`,
        { nodeId: node.id, remediation: nodeRemediation(node) },
      ))
    }
  }
  return warnings
}

function validateNodeNetworkOptions(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  return data.nodes.flatMap((node) => {
    if (!isNodeRenderableForFormat(node, format)) return []
    const { udp, blockQuic } = readNodeNetworkOptions(node.parsedConfig.extra)
    const omitted: string[] = []
    const blockQuicSupported = format === 'surge' || format === 'stash'
      || (format === 'loon' && node.protocol !== 'wireguard')
      || (format === 'egern' && !['http', 'https'].includes(node.protocol))
    if (blockQuic !== undefined && !blockQuicSupported) omitted.push('block-quic')
    if (udp === false && (
      (format === 'singbox' && !SINGBOX_NETWORK_PROTOCOLS.has(node.protocol))
      || (format === 'surge' && !['ss', 'socks5'].includes(node.protocol))
      || (format === 'egern' && ['hysteria2', 'tuic', 'wireguard'].includes(node.protocol))
    )) omitted.push('udp=false')
    if (isNodeOnlyExportFormat(format) && udp !== undefined && ['ss', 'ssr', 'vmess', 'socks5'].includes(node.protocol)) {
      omitted.push('udp')
    }
    if (format === 'shadowrocket' && udp !== undefined && ['ss', 'ssr', 'vmess', 'vless', 'trojan', 'socks5', 'mieru'].includes(node.protocol)) {
      omitted.push('udp')
    }
    if (omitted.length === 0) return []
    return [makeWarning(
      format, 'partial',
      `节点 "${node.name}" 的 ${omitted.join('、')} 无法由 ${format} 导出器在节点级表达；该选项不会生效，请在客户端设置或分流规则中配置`,
      `Node "${node.name}": ${format} cannot export ${omitted.join(', ')} per node. Configure it in the client or routing rules instead.`,
      { code: 'node-network-option-unsupported', nodeId: node.id, remediation: nodeRemediation(node) },
    )]
  })
}

function hasRenderableNode(data: ExportData, format: ExportFormat): boolean {
  return isNodeOnlyExportFormat(format)
    ? data.nodeRows.some(row => nodeToSubscriptionUri(row) !== null)
    : data.nodes.some(node => isNodeRenderableForFormat(node, format))
}

function isNodeRenderableForFormat(node: ExportData['nodes'][number], format: ExportFormat): boolean {
  if (!isNodeProtocolSupportedByExport(node.protocol, format)) return false
  if (['vmess', 'vless', 'trojan'].includes(node.protocol)) {
    if (format === 'loon') return isLoonTransportSupported(node.parsedConfig.network)
    if (format === 'egern') return isEgernTransportSupported(node.protocol, node.parsedConfig.network)
  }
  return true
}

function validateRulesReadiness(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  const groupIds = new Set(data.groups.map(g => g.id))
  const enabledRules = [...data.rules].filter(r => r.enabled).sort((a, b) => a.order - b.order)
  const warnings: CompatibilityWarning[] = []
  for (const rule of enabledRules) {
    const label = formatRuleDiagnostic(rule.type, rule.payload)
    if (!groupIds.has(rule.targetGroupId)) {
      warnings.push(makeWarning(
        format, 'unsupported',
        `规则 ${label} 指向不存在或未导出的策略组 ${rule.targetGroupId}`,
        `Rule ${label} targets a missing or non-exported group ${rule.targetGroupId}.`,
        { ruleId: rule.id, remediation: { target: 'rules', id: rule.id } },
      ))
    }
    const validation = validateAndNormalizeRulePayload(rule.type, rule.payload)
    if (!validation.valid) {
      warnings.push(makeWarning(
        format, 'unsupported',
        `规则 ${label} 的匹配内容无效：${validation.message}`,
        `Rule ${label} has an invalid payload: ${validation.message}.`,
        { ruleId: rule.id, remediation: { target: 'rules', id: rule.id } },
      ))
    }
  }
  return warnings
}

function validateRuleCompatibility(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  const warnings: CompatibilityWarning[] = []
  const enabledRules = [...data.rules].filter(r => r.enabled).sort((a, b) => a.order - b.order)

  for (const rule of enabledRules) {
    const resolution = resolveRuleForExport(rule.type, rule.payload, format)
    const source = formatRuleDiagnostic(rule.type, rule.payload)
    const remediation = { target: 'rules' as const, id: rule.id }
    if (resolution.level === 'unsupported') {
      warnings.push(makeWarning(
        format, 'unsupported',
        `规则 ${source} 不兼容 ${format}，导出时会跳过`,
        `Rule ${source} is not supported by ${format} and will be skipped during export.`,
        { code: 'rule-unsupported', ruleId: rule.id, remediation, transformation: { resource: 'rule', action: 'skip', source, reason: resolution.reason } },
      ))
    } else if (resolution.level === 'partial') {
      warnings.push(makeWarning(
        format, 'partial',
        `规则类型 ${rule.type} 在 ${format} 中只能部分兼容，导出时会按客户端能力降级`,
        `Rule type ${rule.type} is only partially supported by ${format} and will be downgraded during export.`,
        { code: 'rule-partial', ruleId: rule.id, remediation, transformation: { resource: 'rule', action: 'degrade', source, target: formatRuleDiagnostic(resolution.type, resolution.payload), reason: resolution.reason } },
      ))
    }
    if (rule.noResolve && getRuleNoResolveHandling(rule.type, format) === 'omit') {
      warnings.push(makeWarning(
        format, 'partial',
        `规则 ${rule.type},${rule.payload} 使用了 no-resolve，但 ${format} 对该规则没有语义等价选项；导出时会保留匹配条件并省略该选项`,
        `Rule ${rule.type},${rule.payload} uses no-resolve, but ${format} has no semantics-equivalent option for this rule. The match is preserved and the option is omitted during export.`,
        {
          code: 'rule-option-omitted',
          ruleId: rule.id,
          remediation,
          transformation: { resource: 'rule', action: 'omit-option', source: `${source},no-resolve`, target: formatRuleDiagnostic(resolution.type, resolution.payload), reason: 'unsupported-no-resolve' },
        },
      ))
    }
  }
  return warnings
}

function validateRemoteRuleSetsReadiness(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  const groupIds = new Set(data.groups.map(g => g.id))
  const warnings: CompatibilityWarning[] = []
  for (const ruleSet of data.remoteSets) {
    const remediation = { target: 'remote-rule-sets' as const, id: ruleSet.id }
    if (!groupIds.has(ruleSet.targetGroupId)) {
      warnings.push(makeWarning(
        format, 'unsupported',
        `远程规则集 "${ruleSet.name}" 指向不存在或未导出的策略组 ${ruleSet.targetGroupId}`,
        `Remote rule set "${ruleSet.name}" targets a missing or non-exported group ${ruleSet.targetGroupId}.`,
        { remediation },
      ))
    }
    const resolved = resolveRemoteRuleSetForExport(ruleSet, format)
    if (resolved && !isSafeRemoteHttpUrl(resolved.url)) {
      warnings.push(makeWarning(
        format, 'unsupported',
        `远程规则集 "${ruleSet.name}" 的 URL 不是可下载的 http(s) 地址`,
        `Remote rule set "${ruleSet.name}" does not use a downloadable http(s) URL.`,
        { remediation },
      ))
    }
  }
  return warnings
}

function validateRemoteRuleSetCompatibility(data: ExportData, format: ExportFormat): CompatibilityWarning[] {
  const warnings: CompatibilityWarning[] = []
  for (const ruleSet of data.remoteSets) {
    const resolved = resolveRemoteRuleSetForExport(ruleSet, format)
    const convertible = resolved ? getRuleSetConversionTargetFormat(resolved.format, format) !== null : false
    if (!convertible && (!resolved || !isRuleSetFormatCompatible(format, resolved.format))) {
      warnings.push(makeWarning(
        format, 'partial',
        `远程规则集 "${ruleSet.name}" 的格式 ${ruleSet.presetSource === 'quixotic' ? '动态预置' : ruleSet.format} 不兼容 ${format}，导出时会跳过`,
        `Remote rule set "${ruleSet.name}" is not compatible with ${format} and will be skipped during export.`,
        {
          code: 'remote-rule-set-unsupported',
          remediation: { target: 'remote-rule-sets', id: ruleSet.id },
          transformation: { resource: 'remote-rule-set', action: 'skip', source: `${ruleSet.name} (${resolved?.format ?? ruleSet.format})`, reason: 'unsupported-rule-set-format' },
        },
      ))
    }
  }
  return warnings
}
