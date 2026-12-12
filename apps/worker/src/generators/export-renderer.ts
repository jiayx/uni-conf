import type { ExportFormat } from '@uni-conf/types'
import { sanitizeExportLabel } from '@uni-conf/shared'
import type { ExportData } from '../export-data'
import { type ClientGeneratorOptions, safeJsonRecord } from './common'
import { generateMihomoYaml } from './mihomo'
import { generateSingboxJson } from './singbox'
import { generateLoon } from './loon'
import { generateNodeSubscriptionBase64, generateNodeSubscriptionRaw } from './node-subscription'
import {
  generateEgern,
  generateQuantumultX,
  generateShadowrocket,
  generateStashYaml,
  generateSurge,
} from './client-configs'

export interface RenderedExport {
  content: string
  contentType: string
}

const YAML = 'text/yaml; charset=utf-8'
const JSON_CT = 'application/json; charset=utf-8'
const TEXT = 'text/plain; charset=utf-8'

function prepareExportData(data: ExportData): ExportData {
  return {
    ...data,
    nodeRows: data.nodeRows.map(row => ({
      ...row,
      name: sanitizeExportLabel(row.name),
      parsed_config: safeJsonRecord(row.parsed_config),
      raw_config: safeJsonRecord(row.raw_config),
    })),
    groupRows: data.groupRows.map(row => ({ ...row, name: sanitizeExportLabel(row.name) })),
    remoteSetRows: data.remoteSetRows.map(row => ({ ...row, name: sanitizeExportLabel(row.name) })),
    nodes: data.nodes.map(node => ({ ...node, name: sanitizeExportLabel(node.name) })),
    groups: data.groups.map(group => ({ ...group, name: sanitizeExportLabel(group.name) })),
    remoteSets: data.remoteSets.map(ruleSet => ({ ...ruleSet, name: sanitizeExportLabel(ruleSet.name) })),
    collectionNodeNames: Object.fromEntries(
      Object.entries(data.collectionNodeNames).map(([id, names]) => [id, names.map(sanitizeExportLabel)]),
    ),
  }
}

export function renderExportData(
  data: ExportData,
  format: ExportFormat,
  options: ClientGeneratorOptions = {},
): RenderedExport | null {
  const { nodes, groups, rules, remoteSets, nodeRows, groupRows, ruleRows, remoteSetRows, collectionNodeNames } = prepareExportData(data)
  switch (format) {
    case 'mihomo':
      return { content: generateMihomoYaml(nodes, groups, rules, remoteSets, collectionNodeNames, { ...options, ruleSetExportFormat: 'mihomo' }), contentType: YAML }
    case 'stash':
      return { content: generateStashYaml(nodes, groups, rules, remoteSets, collectionNodeNames, options), contentType: YAML }
    case 'singbox':
      return { content: generateSingboxJson(nodes, groups, rules, remoteSets, collectionNodeNames, options), contentType: JSON_CT }
    case 'loon':
      return { content: generateLoon(nodeRows, groupRows, ruleRows, remoteSetRows, collectionNodeNames, options), contentType: TEXT }
    case 'surge':
      return { content: generateSurge(nodeRows, groupRows, ruleRows, remoteSetRows, collectionNodeNames, options), contentType: TEXT }
    case 'shadowrocket':
      return { content: generateShadowrocket(nodeRows, groupRows, ruleRows, remoteSetRows, collectionNodeNames, options), contentType: TEXT }
    case 'quantumultx':
      return { content: generateQuantumultX(nodeRows, groupRows, ruleRows, remoteSetRows, collectionNodeNames, options), contentType: TEXT }
    case 'egern':
      return { content: generateEgern(nodeRows, groupRows, ruleRows, remoteSetRows, collectionNodeNames, options), contentType: YAML }
    case 'nodes_base64':
      return { content: generateNodeSubscriptionBase64(nodeRows), contentType: TEXT }
    case 'nodes_raw':
      return { content: generateNodeSubscriptionRaw(nodeRows), contentType: TEXT }
    default:
      return null
  }
}
