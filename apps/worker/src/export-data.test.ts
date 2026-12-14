import { describe, expect, it } from 'vitest'
import type { NodeCollection, ProxyNode } from '@uni-conf/types'
import {
  applyDefaultExportDedup,
  applyExportNodeNames,
  buildCollectionNodeNames,
  filterRowsByTargetGroup,
  resolveCollectionScopeIds,
} from './export-data'
import { applyCollectionTransforms } from './services/collection-transforms'

const groupRows: Record<string, unknown>[] = [
  {
    id: 'streaming',
    name: 'Streaming',
    collection_ids: '[]',
    group_ids: '["proxy"]',
  },
  {
    id: 'proxy',
    name: 'PROXY',
    collection_ids: '[]',
    group_ids: '["us-auto","hk-auto"]',
  },
  {
    id: 'us-auto',
    name: 'US Auto',
    collection_ids: '["collection-us"]',
    group_ids: '[]',
  },
  {
    id: 'hk-auto',
    name: 'HK Auto',
    collection_ids: '["collection-hk"]',
    group_ids: '[]',
  },
]

describe('export data scoping', () => {
  it('uses policy group collections for full client configs', () => {
    const scopeIds = resolveCollectionScopeIds(groupRows, 'mihomo')

    expect(scopeIds).toEqual(['collection-us', 'collection-hk'])
  })

  it('uses the default node pool when full client configs include global node outlets', () => {
    const scopeIds = resolveCollectionScopeIds(
      [
        ...groupRows,
        {
          id: 'builtin-all-nodes',
          name: '全部节点',
          collection_ids: '["builtin-default-node-pool"]',
          group_ids: '[]',
        },
      ],
      'mihomo',
    )

    expect(scopeIds).toEqual(['collection-us', 'collection-hk', 'builtin-default-node-pool'])
  })

  it('exports all enabled nodes for node subscription formats', () => {
    expect(resolveCollectionScopeIds(groupRows, 'nodes_raw')).toEqual([])
    expect(resolveCollectionScopeIds(groupRows, 'nodes_base64')).toEqual([])
  })

  it('filters rules and remote rule sets whose target group is not exported', () => {
    const filtered = filterRowsByTargetGroup(
      [
        { id: 'rule-1', target_group_id: 'proxy' },
        { id: 'rule-2', target_group_id: 'disabled' },
        { id: 'rule-3', targetGroupId: 'streaming' },
        { id: 'rule-4', target_group_id: 'disabled', target_override_group_id: 'proxy' },
      ],
      new Set(['proxy', 'streaming']),
    )

    expect(filtered.map(row => row.id)).toEqual(['rule-1', 'rule-3', 'rule-4'])
  })

  it('renames exported nodes with region, source, and sequence', () => {
    const renamed = applyExportNodeNames(
      [
        { id: 'node-1', source_id: 'source-a', name: 'HK 01', country_code: 'HK' },
        { id: 'node-2', source_id: 'source-a', name: 'HK 02', country_code: 'HK' },
        { id: 'node-3', source_id: 'source-b', name: 'Unknown' },
      ],
      new Map([
        ['source-a', 'Airport A'],
        ['source-b', '机场/B'],
      ]),
      'smart',
    )

    expect(renamed.map(row => row.name)).toEqual([
      'HK - Airport A - 01',
      'HK - Airport A - 02',
      'Other - 机场-B - 01',
    ])
  })

  it('supports single-source smart naming and conflict-only original disambiguation', () => {
    const singleSourceRows = [
      { id: 'node-1', source_id: 'source-a', name: 'HK 01', country_code: 'HK' },
      { id: 'node-2', source_id: 'source-a', name: 'HK 02', country_code: 'HK' },
      { id: 'node-3', source_id: 'source-a', name: 'JP 01', country_code: 'JP' },
    ]
    const sources = new Map([
      ['source-a', 'Airport A'],
      ['source-b', 'Airport B'],
    ])

    expect(applyExportNodeNames(singleSourceRows, sources, 'smart').map(row => row.name)).toEqual([
      'HK - 01',
      'HK - 02',
      'JP - 01',
    ])
    expect(applyExportNodeNames(singleSourceRows, sources, 'original').map(row => row.name)).toEqual([
      'HK 01',
      'HK 02',
      'JP 01',
    ])
    expect(applyExportNodeNames([
      { id: 'node-1', source_id: 'source-a', name: 'HK 01' },
      { id: 'node-2', source_id: 'source-b', name: 'HK 01' },
    ], sources, 'original').map(row => row.name)).toEqual([
      'HK 01 - Airport A',
      'HK 01 - Airport B',
    ])
    expect(applyExportNodeNames([
      { id: 'node-1', source_id: 'source-a', name: 'HK 01' },
      { id: 'node-2', source_id: 'source-a', name: 'HK 01' },
    ], sources, 'original').map(row => row.name)).toEqual([
      'HK 01 - 01',
      'HK 01 - 02',
    ])
    expect(applyExportNodeNames([
      { id: 'node-1', source_id: 'source-a', name: 'HK 01' },
      { id: 'node-2', source_id: 'source-a', name: 'HK 01' },
      { id: 'node-3', source_id: 'source-b', name: 'HK 01' },
    ], sources, 'original').map(row => row.name)).toEqual([
      'HK 01 - Airport A - 01',
      'HK 01 - Airport A - 02',
      'HK 01 - Airport B',
    ])
  })

  it('deduplicates exported nodes by full parsed config before naming', () => {
    const rows = applyDefaultExportDedup([
      { id: 'node-1', parsed_config: '{"protocol":"trojan","server":"same.example.com","port":443,"extra":{}}' },
      { id: 'node-2', parsed_config: '{"protocol":"trojan","server":"same.example.com","port":443,"extra":{}}' },
      { id: 'node-3', parsed_config: '{"protocol":"trojan","server":"other.example.com","port":443,"extra":{}}' },
    ])

    expect(rows.map(row => row.id)).toEqual(['node-1', 'node-3'])
  })

  it('falls back to protocol server and port when parsed config is unavailable', () => {
    const rows = applyDefaultExportDedup([
      { id: 'node-1', protocol: 'trojan', server: 'same.example.com', port: 443 },
      { id: 'node-2', protocol: 'trojan', server: 'same.example.com', port: 443 },
      { id: 'node-3', protocol: 'vless', server: 'same.example.com', port: 443 },
    ])

    expect(rows.map(row => row.id)).toEqual(['node-1', 'node-3'])
  })

  it('applies collection filters and dedup consistently between preview and export', () => {
    const collection = makeCollection({
      dedup: 'name',
      sort: 'manual',
    })

    const nodes = applyCollectionTransforms([
      makeNode('node-1', 'HK 01'),
      makeNode('node-2', 'HK 01'),
    ], collection)

    expect(nodes.map(node => [node.id, node.name])).toEqual([
      ['node-1', 'HK 01'],
    ])
  })

  it('builds collection node names from final exported names', () => {
    const collectionRows = new Map([
      ['collection-hk', [
        { id: 'node-1', name: 'Original HK 01' },
        { id: 'node-2', name: 'Original HK 02' },
      ]],
    ])
    const names = buildCollectionNodeNames(collectionRows, [
      { id: 'node-1', name: 'HK - Airport A - 01' },
      { id: 'node-2', name: 'HK - Airport A - 02' },
    ])

    expect(names).toEqual({
      'collection-hk': ['HK - Airport A - 01', 'HK - Airport A - 02'],
    })
  })

  it('maps deduplicated collection members to the retained exported node name', () => {
    const duplicateConfig = '{"protocol":"trojan","server":"same.example.com","port":443,"extra":{}}'
    const collectionRows = new Map([
      ['collection-a', [
        { id: 'node-a', name: 'A 01', parsed_config: duplicateConfig },
      ]],
      ['collection-b', [
        { id: 'node-b', name: 'B 01', parsed_config: duplicateConfig },
      ]],
    ])
    const exportedRows = applyExportNodeNames(
      applyDefaultExportDedup([
        { id: 'node-a', source_id: 'source-a', name: 'A 01', country_code: 'US', parsed_config: duplicateConfig },
        { id: 'node-b', source_id: 'source-b', name: 'B 01', country_code: 'US', parsed_config: duplicateConfig },
      ]),
      new Map([['source-a', 'Airport A'], ['source-b', 'Airport B']]),
      'smart',
    )

    expect(exportedRows.map((row) => row.id)).toEqual(['node-a'])
    expect(buildCollectionNodeNames(collectionRows, exportedRows)).toEqual({
      'collection-a': ['US - 01'],
      'collection-b': ['US - 01'],
    })
  })

  it('deduplicates semantically identical configs regardless of JSON key order or display name', () => {
    const rows = applyDefaultExportDedup([
      {
        id: 'node-a', name: 'A', protocol: 'trojan', server: 'EXAMPLE.COM', port: 443,
        parsed_config: '{"protocol":"trojan","server":"EXAMPLE.COM","port":443,"password":"secret","extra":{"sni":"example.com"}}',
      },
      {
        id: 'node-b', name: 'B', protocol: 'trojan', server: 'example.com', port: 443,
        parsed_config: '{"extra":{"sni":"example.com"},"password":"secret","port":443,"server":"example.com","protocol":"trojan"}',
      },
    ])

    expect(rows.map((row) => row.id)).toEqual(['node-a'])
  })

  it('sanitizes original exported node names before line-oriented serialization', () => {
    expect(applyExportNodeNames([
      { id: 'node-a', name: 'Good\nInjected = bad,#comment', protocol: 'ss', server: 'a', port: 1 },
    ], new Map(), 'original')[0]?.name).toBe('Good Injected ＝ bad，＃comment')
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
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  }
}

function makeNode(id: string, name: string): ProxyNode {
  return {
    id,
    sourceId: 'source-a',
    name,
    protocol: 'trojan',
    server: `${id}.example.com`,
    port: 443,
    enabled: true,
    tags: [],
    rawConfig: {},
    parsedConfig: { protocol: 'trojan', server: `${id}.example.com`, port: 443, extra: {} },
    isManual: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}
