import { describe, expect, it, vi } from 'vitest'
import type { RuleSetCatalogSnapshot } from '@uni-conf/types'
import {
  getRuleSetCatalogSnapshot,
  refreshRuleSetCatalogSnapshot,
  refreshRuleSetCatalogSnapshotIfDue,
} from './rule-set-catalogs'

describe('rule-set catalog snapshots', () => {
  it('uses the bundled managed snapshot when KV is empty', async () => {
    const kv = { get: vi.fn(async () => null) } as unknown as KVNamespace
    const snapshot = await getRuleSetCatalogSnapshot(kv)

    expect(snapshot.catalogs.map((catalog) => catalog.id)).toEqual(['quixotic', 'broker-rules'])
    expect(snapshot.catalogs.flatMap((catalog) => catalog.items)).toHaveLength(47)
    expect(
      snapshot.catalogs.find((catalog) => catalog.id === 'broker-rules')?.items[0],
    ).toMatchObject({ id: 'broker', suggestedTarget: 'Broker', provisioning: 'scenario' })
    expect(
      snapshot.catalogs.find((catalog) => catalog.id === 'quixotic')?.items.find((item) => item.id === 'private')?.sources[0],
    ).toMatchObject({
      sourceId: 'mihomo',
      url: 'https://raw.githubusercontent.com/QuixoticHeart/rule-set/ruleset/meta/private.list',
      default: true,
    })
  })

  it('prefers the latest valid snapshot from KV v5 cache envelope', async () => {
    const cached: RuleSetCatalogSnapshot = {
      schemaVersion: 1,
      generatedAt: '2026-07-27T00:00:00.000Z',
      catalogs: [
        { id: 'quixotic', name: 'Cached Quixotic', repositoryUrl: 'https://github.com/QuixoticHeart/rule-set', branch: 'ruleset', syncedAt: '2026-07-27T00:00:00.000Z', items: [] },
        { id: 'broker-rules', name: 'Cached Broker', repositoryUrl: 'https://github.com/forecho/broker-rules', branch: 'main', syncedAt: '2026-07-27T00:00:00.000Z', items: [] },
      ],
    }
    const kv = {
      get: vi.fn(async () => ({ snapshot: cached, etags: { 'QuixoticHeart/rule-set@ruleset': '"etag-1"' }, branchShas: {} })),
    } as unknown as KVNamespace

    expect((await getRuleSetCatalogSnapshot(kv)).catalogs[0]?.name).toBe('Cached Quixotic')
  })

  it('scans unique (repo, branch) via Git Trees API, forwards GITHUB_TOKEN, and stores etags + branchShas in KV', async () => {
    const fetcher = createCatalogFetcher()
    const put = vi.fn(async () => undefined)
    const kv = { get: vi.fn(async () => null), put } as unknown as KVNamespace

    const snapshot = await refreshRuleSetCatalogSnapshot({ KV: kv, GITHUB_TOKEN: 'ghp_test_token' }, fetcher)

    const apiCalls = fetcher.mock.calls.filter(([input]) => String(input).includes('api.github.com'))
    expect(apiCalls).toHaveLength(3)
    for (const [input, init] of apiCalls) {
      expect(String(input)).toContain('/git/trees/')
      expect(String(input)).toContain('recursive=1')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ghp_test_token')
    }

    const quixotic = snapshot.catalogs.find(catalog => catalog.id === 'quixotic')!
    expect(quixotic.commitSha).toBe('1111111111111111111111111111111111111111')
    expect(quixotic.items).toContainEqual(expect.objectContaining({ id: 'telegram', provisioning: 'optional' }))

    expect(put).toHaveBeenCalledOnce()
    const [cacheKey, rawStored] = put.mock.calls[0] as unknown as [string, string]
    expect(cacheKey).toBe('rule-set-catalogs:v5')
    const stored = JSON.parse(rawStored) as { etags: Record<string, string>; branchShas: Record<string, string> }
    expect(stored.etags).toEqual({
      'QuixoticHeart/rule-set@ruleset': '"etag-quixotic-ruleset"',
      'QuixoticHeart/rule-set@master': '"etag-quixotic-master"',
      'forecho/broker-rules@main': '"etag-broker-main"',
    })
    expect(stored.branchShas).toEqual({
      'QuixoticHeart/rule-set@ruleset': '1111111111111111111111111111111111111111',
      'QuixoticHeart/rule-set@master': '2222222222222222222222222222222222222222',
      'forecho/broker-rules@main': '3333333333333333333333333333333333333333',
    })
  })

  it('skips api.github.com completely (0 REST calls) when Git info/refs commit SHAs are unchanged', async () => {
    const kv = createMemoryKv()
    const first = await refreshRuleSetCatalogSnapshot({ KV: kv }, createCatalogFetcher())

    const secondFetcher = createCatalogFetcher()
    const second = await refreshRuleSetCatalogSnapshot({ KV: kv }, secondFetcher)

    const apiCalls = secondFetcher.mock.calls.filter(([input]) => String(input).includes('api.github.com'))
    expect(apiCalls).toHaveLength(0)
    expect(second.catalogs.map(c => ({ id: c.id, items: c.items }))).toEqual(
      first.catalogs.map(c => ({ id: c.id, items: c.items })),
    )
  })

  it('reuses cached catalog items on 304 Not Modified when info/refs is unavailable', async () => {
    const kv = createMemoryKv()
    const first = await refreshRuleSetCatalogSnapshot({ KV: kv }, createCatalogFetcher({ failRefs: true }))

    const notModifiedFetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/info/refs')) return new Response('unavailable', { status: 503 })
      const headers = new Headers(init?.headers)
      expect(headers.get('If-None-Match')).toMatch(/^"etag-/)
      return new Response(null, { status: 304, headers: { ETag: headers.get('If-None-Match')! } })
    })

    const second = await refreshRuleSetCatalogSnapshot({ KV: kv }, notModifiedFetcher)
    expect(second.catalogs.map(c => ({ id: c.id, items: c.items }))).toEqual(
      first.catalogs.map(c => ({ id: c.id, items: c.items })),
    )
  })

  it('falls back to jsDelivr when api.github.com is rate-limited without a token', async () => {
    const kv = createMemoryKv()
    const rateLimitedFetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/info/refs')) return new Response('', { status: 404 })
      if (url.includes('api.github.com')) return new Response('rate limited', { status: 403, headers: { 'x-ratelimit-reset': '9999999999' } })
      if (url.includes('data.jsdelivr.com/v1/packages/gh/QuixoticHeart/rule-set@ruleset')) {
        return new Response(JSON.stringify({
          files: [
            { name: '/meta/ai.list' }, { name: '/stash/ai.list' }, { name: '/singbox/version5/ai.srs' },
            { name: '/surge/ai.list' }, { name: '/loon/ai.list' }, { name: '/shadowrocket/ai.list' },
            { name: '/quantumultx/ai.list' }, { name: '/egern/ai.yaml' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.includes('data.jsdelivr.com/v1/packages/gh/QuixoticHeart/rule-set@master')) {
        return new Response(JSON.stringify({ files: [{ name: '/custom/telegram.list' }] }), { status: 200 })
      }
      if (url.includes('data.jsdelivr.com/v1/packages/gh/forecho/broker-rules@main')) {
        return new Response(JSON.stringify({
          files: [
            { name: '/rule/Clash/Broker.yaml' }, { name: '/rule/Stash/Broker.yaml' }, { name: '/rule/Surge/Broker.list' },
            { name: '/rule/Loon/Broker.list' }, { name: '/rule/Shadowrocket/Broker.list' }, { name: '/rule/QuantumultX/Broker.list' },
          ],
        }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    })

    const snapshot = await refreshRuleSetCatalogSnapshot({ KV: kv }, rateLimitedFetcher)
    expect(snapshot.catalogs.find(c => c.id === 'quixotic')?.items).toContainEqual(expect.objectContaining({ id: 'telegram' }))
    expect(snapshot.catalogs.find(c => c.id === 'broker-rules')?.items).toContainEqual(expect.objectContaining({ id: 'broker' }))
  })

  it('backs off silently during cron refresh when rate-limited and fallback is unavailable', async () => {
    const kv = createMemoryKv()
    const nowMs = Date.parse('2026-12-14T00:00:00.000Z')
    const blockedFetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('api.github.com')) {
        return new Response('rate limit', { status: 403, headers: { 'x-ratelimit-reset': String(Math.floor(nowMs / 1000) + 1200) } })
      }
      return new Response('too large', { status: 403 })
    })

    const firstAttempt = await refreshRuleSetCatalogSnapshotIfDue({ KV: kv }, nowMs, blockedFetcher)
    expect(firstAttempt).toBeNull()

    // Within cooldown window, cron does not even invoke fetch.
    const nextFetcher = vi.fn()
    const skipped = await refreshRuleSetCatalogSnapshotIfDue({ KV: kv }, nowMs + 5 * 60 * 1000, nextFetcher)
    expect(skipped).toBeNull()
    expect(nextFetcher).not.toHaveBeenCalled()
  })

  it('refreshes immediately when KV has no full catalog snapshot', async () => {
    const snapshot = await refreshRuleSetCatalogSnapshotIfDue({ KV: createMemoryKv() }, Date.now(), createCatalogFetcher())
    expect(snapshot?.catalogs.find((catalog) => catalog.id === 'quixotic')?.items).toContainEqual(
      expect.objectContaining({ id: 'telegram' }),
    )
  })
})

function createMemoryKv(): KVNamespace {
  const store = new Map<string, string>()
  return {
    get: vi.fn(async (key: string, type?: string) => {
      const value = store.get(key)
      if (!value) return null
      return type === 'json' ? JSON.parse(value) : value
    }),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value)
    }),
  } as unknown as KVNamespace
}

function createCatalogFetcher(options: { failRefs?: boolean } = {}) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/QuixoticHeart/rule-set.git/info/refs')) {
      if (options.failRefs) return new Response('err', { status: 503 })
      return new Response(
        '003f2222222222222222222222222222222222222222 refs/heads/master\n00401111111111111111111111111111111111111111 refs/heads/ruleset\n',
        { status: 200 },
      )
    }
    if (url.includes('/forecho/broker-rules.git/info/refs')) {
      if (options.failRefs) return new Response('err', { status: 503 })
      return new Response('003d3333333333333333333333333333333333333333 refs/heads/main\n', { status: 200 })
    }
    if (url.includes('/QuixoticHeart/rule-set/git/trees/ruleset')) {
      const dirs = [
        { path: 'meta', ext: 'list', includeResolve: true },
        { path: 'stash', ext: 'list', includeResolve: true },
        { path: 'singbox/version5', ext: 'srs', includeResolve: false },
        { path: 'surge', ext: 'list', includeResolve: true },
        { path: 'loon', ext: 'list', includeResolve: true },
        { path: 'shadowrocket', ext: 'list', includeResolve: true },
        { path: 'quantumultx', ext: 'list', includeResolve: false },
        { path: 'egern', ext: 'yaml', includeResolve: true },
      ]
      const tree = dirs.flatMap(({ path, ext, includeResolve }) => [
        { type: 'blob', path: `${path}/ai.${ext}` },
        { type: 'blob', path: `${path}/cncidr.${ext}` },
        ...(includeResolve ? [{ type: 'blob', path: `${path}/cncidr-resolve.${ext}` }] : []),
      ])
      return new Response(JSON.stringify({ sha: 'tree-quixotic-ruleset', tree }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"etag-quixotic-ruleset"' },
      })
    }
    if (url.includes('/QuixoticHeart/rule-set/git/trees/master')) {
      return new Response(
        JSON.stringify({ sha: 'tree-quixotic-master', tree: [{ type: 'blob', path: 'custom/telegram.list' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"etag-quixotic-master"' } },
      )
    }
    if (url.includes('/forecho/broker-rules/git/trees/main')) {
      return new Response(
        JSON.stringify({
          sha: 'tree-broker-main',
          tree: [
            { type: 'blob', path: 'rule/Clash/Broker.yaml' },
            { type: 'blob', path: 'rule/Stash/Broker.yaml' },
            { type: 'blob', path: 'rule/Surge/Broker.list' },
            { type: 'blob', path: 'rule/Loon/Broker.list' },
            { type: 'blob', path: 'rule/Shadowrocket/Broker.list' },
            { type: 'blob', path: 'rule/QuantumultX/Broker.list' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"etag-broker-main"' } },
      )
    }
    return new Response('Not found', { status: 404 })
  })
}
