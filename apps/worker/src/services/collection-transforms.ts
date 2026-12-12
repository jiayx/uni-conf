import type { NodeCollection, NodeFilter, NodeRename, ProxyNode } from '@uni-conf/types'
import { proxyConnectionFingerprint, standardizeCountryName } from '@uni-conf/shared'

const EMOJI_RE = /[\u{1F000}-\u{1FFFF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]|[\u{FE00}-\u{FE0F}]|[\u{1F1E0}-\u{1F1FF}]/gu

export function applyCollectionTransforms(nodes: ProxyNode[], collection: NodeCollection): ProxyNode[] {
  return applySort(
    applyDedup(
      applyRenames(
        applyFilters(nodes, collection.filters),
        collection.renames,
      ),
      collection.dedup,
    ),
    collection.sort,
    collection.sortCountryOrder,
  )
}

function applyFilters(nodes: ProxyNode[], filters: NodeFilter[]): ProxyNode[] {
  const enabled = filters.filter(f => f.enabled)
  return enabled.length === 0 ? nodes : nodes.filter(node => enabled.every(f => matchesFilter(node, f)))
}

function applyRename(name: string, rename: NodeRename): string {
  switch (rename.type) {
    case 'replace': return rename.pattern ? name.split(rename.pattern).join(rename.replacement ?? '') : name
    case 'regex':
      if (!rename.pattern) return name
      try { return name.replace(new RegExp(rename.pattern, 'g'), rename.replacement ?? '') } catch { return name }
    case 'prefix': return (rename.replacement ?? '') + name
    case 'suffix': return name + (rename.replacement ?? '')
    case 'strip_emoji': return name.replace(EMOJI_RE, '').trim()
    case 'standardize_country': return standardizeCountryName(name)
    default: return name
  }
}

function applyRenames(nodes: ProxyNode[], renames: NodeRename[]): ProxyNode[] {
  const enabled = [...renames].sort((a, b) => a.order - b.order).filter(r => r.enabled)
  const nonAuto = enabled.filter(r => r.type !== 'auto_number')
  const renamed = nodes.map(node => ({ ...node, name: nonAuto.reduce((cur, r) => applyRename(cur, r), node.name) }))
  if (!enabled.some(r => r.type === 'auto_number')) return renamed

  const counts = new Map<string, number>()
  for (const node of renamed) counts.set(node.name, (counts.get(node.name) ?? 0) + 1)
  const indices = new Map<string, number>()
  return renamed.map((node) => {
    if ((counts.get(node.name) ?? 1) <= 1) return node
    const idx = (indices.get(node.name) ?? 0) + 1
    indices.set(node.name, idx)
    return { ...node, name: `${node.name} ${idx.toString().padStart(2, '0')}` }
  })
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

function applySort(nodes: ProxyNode[], strategy: NodeCollection['sort'], countryOrder?: string[]): ProxyNode[] {
  const sorted = [...nodes]
  if (strategy === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name))
  else if (strategy === 'protocol') sorted.sort((a, b) => a.protocol.localeCompare(b.protocol))
  else if (strategy === 'source') sorted.sort((a, b) => a.sourceId.localeCompare(b.sourceId))
  else if (strategy === 'country') {
    const order = countryOrder ?? []
    sorted.sort((a, b) => {
      const ai = order.indexOf(a.countryCode ?? '')
      const bi = order.indexOf(b.countryCode ?? '')
      if (ai === -1 && bi === -1) return (a.countryCode ?? '').localeCompare(b.countryCode ?? '')
      return ai === -1 ? 1 : bi === -1 ? -1 : ai - bi
    })
  }
  return sorted
}
