import { describe, expect, it } from 'vitest'
import { convertRuleSetContent } from '@uni-conf/rule-set'
import type { RemoteRuleSet } from '@uni-conf/types'
import {
  getConvertedRemoteRuleSet,
  RuleSetConversionError,
} from './rule-set-conversion'

describe('rule set conversion orchestration', () => {
  it('caches converted content and reuses it without another upstream request', async () => {
    const values = new Map<string, string>()
    const kv = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => { values.set(key, value) },
    } as unknown as KVNamespace
    let fetchCount = 0
    const fetcher = async () => {
      fetchCount += 1
      return new Response('payload:\n  - DOMAIN-SUFFIX,example.com\n')
    }
    const source = makeRuleSet()

    const first = await getConvertedRemoteRuleSet(source, 'singbox', { kv, fetcher })
    const second = await getConvertedRemoteRuleSet(source, 'singbox', { kv, fetcher })

    expect(first).toEqual(second)
    expect(fetchCount).toBe(1)
    expect(values.size).toBe(1)
    expect([...values.keys()][0]).toMatch(/^converted-rule-set:v11:[a-f0-9]{64}$/)
  })

  it('ignores structurally corrupt cached JSON and rebuilds it from upstream', async () => {
    const values = new Map<string, string>()
    const kv = {
      get: async () => JSON.stringify({
        content: 42,
        contentType: 'application/json',
        convertedRuleCount: 'many',
        skippedRuleCount: -1,
      }),
      put: async (key: string, value: string) => { values.set(key, value) },
    } as unknown as KVNamespace
    let fetchCount = 0
    const result = await getConvertedRemoteRuleSet(makeRuleSet(), 'singbox', {
      kv,
      fetcher: async () => {
        fetchCount += 1
        return new Response('payload:\n  - DOMAIN-SUFFIX,current.example\n')
      },
    })

    expect(fetchCount).toBe(1)
    expect(result.content).toContain('current.example')
    expect(values.size).toBe(1)
  })

  it('bypasses stale content for an explicit preview and refreshes the shared cache', async () => {
    const values = new Map<string, string>()
    const kv = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => { values.set(key, value) },
    } as unknown as KVNamespace
    let upstreamDomain = 'old.example'
    let fetchCount = 0
    const fetcher = async () => {
      fetchCount += 1
      return new Response(`payload:\n  - DOMAIN-SUFFIX,${upstreamDomain}\n`)
    }
    const source = makeRuleSet()

    const initial = await getConvertedRemoteRuleSet(source, 'singbox', { kv, fetcher })
    upstreamDomain = 'current.example'
    const refreshed = await getConvertedRemoteRuleSet(source, 'singbox', {
      kv,
      fetcher,
      bypassCache: true,
    })
    const reused = await getConvertedRemoteRuleSet(source, 'singbox', { kv, fetcher })

    expect(initial.content).toContain('old.example')
    expect(refreshed.content).toContain('current.example')
    expect(reused.content).toBe(refreshed.content)
    expect(fetchCount).toBe(2)
  })

  it('rejects oversized conversion sources before reading their bodies', async () => {
    await expect(getConvertedRemoteRuleSet(makeRuleSet(), 'singbox', {
      fetcher: async () => new Response('small', { headers: { 'content-length': String(4 * 1024 * 1024 + 1) } }),
    })).rejects.toMatchObject({ code: 'too_large' } satisfies Partial<RuleSetConversionError>)
  })

  it('counts non-string YAML payload entries instead of silently dropping them', () => {
    const converted = convertRuleSetContent(
      { format: 'clash', behavior: 'classical' },
      'singbox',
      'payload:\n  - DOMAIN-SUFFIX,example.com\n  - 443\n  - { type: DOMAIN, value: hidden.example }\n',
    )
    expect(converted.convertedRuleCount).toBe(1)
    expect(converted.skippedRuleCount).toBe(2)
    expect(converted.skippedRuleTypes).toEqual({ INVALID: 2 })
  })
})

function makeRuleSet(): RemoteRuleSet {
  return {
    id: 'rules-1', name: 'Rules', url: 'https://rules.example.com/list.yaml', format: 'clash',
    behavior: 'classical', sourceOverrides: {}, targetGroupId: 'group-1', updateInterval: 12, enabled: true, sortOrder: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}
