import { describe, expect, it } from 'vitest'
import type { NodeCollection, ProxyNode } from '@uni-conf/types'
import { applyCollectionTransforms } from './collection-transforms'

const createdAt = '2026-01-01T00:00:00.000Z'

describe('collection transforms', () => {
  it('applies filters, deduplication, and sorting in preview/export order', () => {
    const collection = makeCollection({
      filters: [
        { id: 'tag', field: 'tag', operator: 'in', value: ['streaming'], enabled: true },
      ],
      dedup: 'name',
      sort: 'name',
    })

    const nodes = applyCollectionTransforms([
      makeNode('node-2', 'US 01', ['streaming'], 'us.example.com', 'US'),
      makeNode('node-1', 'HK 01', ['streaming'], 'hk-1.example.com', 'HK'),
      makeNode('node-dup', 'HK 01', ['streaming'], 'hk-2.example.com', 'HK'),
      makeNode('node-3', 'JP 01', ['native'], 'jp.example.com', 'JP'),
    ], collection)

    expect(nodes.map(node => [node.id, node.name])).toEqual([
      ['node-1', 'HK 01'],
      ['node-2', 'US 01'],
    ])
  })

  it('sorts by country code alphabetically when sort is country', () => {
    const collection = makeCollection({
      dedup: 'full_config',
      sort: 'country',
    })

    const nodes = applyCollectionTransforms([
      makeNode('node-us', 'US 01', [], 'us.example.com', 'US'),
      makeNode('node-hk', 'HK 01', [], 'hk.example.com', 'HK'),
      makeNode('node-jp', 'JP 01', [], 'jp.example.com', 'JP'),
    ], collection)

    expect(nodes.map(node => node.countryCode)).toEqual(['HK', 'JP', 'US'])
  })
})

function makeCollection(patch: Partial<NodeCollection>): NodeCollection {
  return {
    id: 'collection-1',
    name: 'Collection',
    sourceIds: [],
    nodeIds: [],
    filters: [],
    dedup: 'name',
    sort: 'country',
    enabled: true,
    createdAt,
    updatedAt: createdAt,
    ...patch,
  }
}

function makeNode(
  id: string,
  name: string,
  tags: string[] = [],
  server = `${id}.example.com`,
  countryCode = 'HK',
): ProxyNode {
  return {
    id,
    sourceId: 'source-a',
    name,
    protocol: 'trojan',
    server,
    port: 443,
    countryCode,
    enabled: true,
    tags,
    rawConfig: {},
    parsedConfig: { protocol: 'trojan', server, port: 443, extra: {} },
    isManual: false,
    createdAt,
    updatedAt: createdAt,
  }
}
