import type { NodeCollection, NodeFilter, ProxyNode } from '@uni-conf/types'
import { proxyConnectionFingerprint } from '@uni-conf/shared'

export function applyCollectionTransforms(nodes: ProxyNode[], collection: NodeCollection): ProxyNode[] {
  return applySort(
    applyDedup(
      applyFilters(nodes, collection.filters),
      collection.dedup,
    ),
    collection.sort,
  )
}

function applyFilters(nodes: ProxyNode[], filters: NodeFilter[]): ProxyNode[] {
  const enabled = filters.filter(f => f.enabled)
  return enabled.length === 0 ? nodes : nodes.filter(node => enabled.every(f => matchesFilter(node, f)))
}

function getNodeFieldValue(node: ProxyNode, field: NodeFilter['field']): string | string[] {
  switch (field) {
    case 'name': return node.name
    case 'server': return node.server
    case 'protocol': return node.protocol
    case 'country': return node.country ?? ''
    case 'countryCode': return node.countryCode ?? ''
    case 'tag': return node.tags
    case 'sourceId': return node.sourceId
    default: return ''
  }
}

function matchesFilter(node: ProxyNode, filter: NodeFilter): boolean {
  const fieldValue = getNodeFieldValue(node, filter.field)
  const filterValue = filter.value
  const firstValue = Array.isArray(filterValue) ? filterValue[0] : filterValue
  if (firstValue === undefined) return true

  const negated = filter.operator.startsWith('not_')
  const baseOp = negated ? filter.operator.slice(4) : filter.operator
  const textValue = Array.isArray(fieldValue) ? fieldValue.join(' ') : fieldValue

  let matched: boolean
  switch (baseOp) {
    case 'contains': matched = textValue.toLowerCase().includes(firstValue.toLowerCase()); break
    case 'equals': matched = textValue === firstValue; break
    case 'regex':
      try { matched = new RegExp(firstValue, 'i').test(textValue) } catch { return negated }
      break
    case 'in': {
      const items = Array.isArray(filterValue) ? filterValue : [filterValue]
      matched = Array.isArray(fieldValue) ? fieldValue.some(v => items.includes(v)) : items.includes(fieldValue)
      break
    }
    default: return true
  }
  return negated ? !matched : matched
}

function applyDedup(nodes: ProxyNode[], strategy: NodeCollection['dedup']): ProxyNode[] {
  const seen = new Set<string>()
  const keyOf = (node: ProxyNode) => {
    switch (strategy) {
      case 'name': return node.name
      case 'server_port': return `${node.server}:${node.port}`
      case 'protocol_server_port': return `${node.protocol}:${node.server}:${node.port}`
      case 'full_config': return proxyConnectionFingerprint(node)
      default: return node.id
    }
  }
  return nodes.filter((node) => {
    const key = keyOf(node)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function applySort(nodes: ProxyNode[], strategy: NodeCollection['sort']): ProxyNode[] {
  const sorted = [...nodes]
  if (strategy === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name))
  else if (strategy === 'protocol') sorted.sort((a, b) => a.protocol.localeCompare(b.protocol))
  else if (strategy === 'source') sorted.sort((a, b) => a.sourceId.localeCompare(b.sourceId))
  else if (strategy === 'country') {
    sorted.sort((a, b) => (a.countryCode ?? '').localeCompare(b.countryCode ?? ''))
  }
  return sorted
}
