import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NodeCollection, ProxyGroup, ProxyNode, ProxyRule, ProxySource } from '@uni-conf/types'
import { api } from '@/lib/api'
import { useCollectionsStore } from './collections.store'
import { useGroupsStore } from './groups.store'
import { useNodesStore } from './nodes.store'
import { useRulesStore } from './rules.store'
import { useSettingsStore } from './settings.store'
import { useSourcesStore } from './sources.store'

vi.mock('@/lib/api', () => ({
  api: {
    collections: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), preview: vi.fn() },
    groups: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), reorder: vi.fn() },
    nodes: { listAll: vi.fn(), create: vi.fn(), update: vi.fn(), setEnabled: vi.fn(), remove: vi.fn() },
    rules: { list: vi.fn(), create: vi.fn(), update: vi.fn(), setEnabled: vi.fn(), remove: vi.fn(), reorder: vi.fn(), batchCreate: vi.fn() },
    sources: { list: vi.fn(), create: vi.fn(), import: vi.fn(), update: vi.fn(), remove: vi.fn(), refresh: vi.fn() },
  },
}))

const timestamps = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
const collection: NodeCollection = { id: 'c1', name: 'C1', sourceIds: [], nodeIds: [], filters: [], dedup: 'name', sort: 'name', enabled: true, ...timestamps }
const node: ProxyNode = { id: 'n1', sourceId: 's1', name: 'N1', protocol: 'trojan', server: 'example.com', port: 443, enabled: true, tags: [], rawConfig: {}, parsedConfig: { protocol: 'trojan', server: 'example.com', port: 443, extra: {} }, isManual: true, ...timestamps }
const group: ProxyGroup = { id: 'g1', name: 'G1', type: 'select', collectionIds: [], groupIds: [], builtins: [], enabled: true, order: 1, isBuiltin: false, ...timestamps }
const rule: ProxyRule = { id: 'r1', type: 'DOMAIN', payload: 'example.com', targetGroupId: 'g1', enabled: true, order: 1, compatibility: [], ...timestamps }
const source: ProxySource = { id: 's1', name: 'S1', type: 'url', format: 'auto', enabled: true, nodeCount: 1, tags: [], groups: [], ...timestamps }

describe('Zustand API stores', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useCollectionsStore.setState({ collections: [], previews: {}, loading: false, error: null })
    useGroupsStore.setState({ groups: [], loading: false, error: null })
    useNodesStore.setState({ nodes: [], loading: false, error: null })
    useRulesStore.setState({ rules: [], loading: false, error: null })
    useSourcesStore.setState({ sources: [], loading: false, error: null, refreshResults: {}, refreshErrors: {} })
  })

  it('covers collection fetch, mutations, preview, and error state', async () => {
    vi.mocked(api.collections.list).mockResolvedValue([{ ...collection, nodeCount: 1 }])
    vi.mocked(api.collections.create).mockResolvedValue(collection)
    vi.mocked(api.collections.update).mockResolvedValue({ ...collection, name: 'Updated' })
    vi.mocked(api.collections.preview).mockResolvedValue([node])
    vi.mocked(api.collections.remove).mockResolvedValue(undefined)
    const state = useCollectionsStore.getState()
    await state.fetchCollections()
    await state.addCollection(collection)
    await state.updateCollection('c1', { name: 'Updated' })
    expect(await state.previewCollection('c1')).toEqual([node])
    await state.deleteCollection('c1')
    expect(useCollectionsStore.getState().collections).toEqual([])
    expect(useCollectionsStore.getState().previews).toEqual({})
    const failure = new Error('offline')
    vi.mocked(api.collections.list).mockRejectedValue(failure)
    await state.fetchCollections()
    expect(useCollectionsStore.getState().error).toBe(failure)
  })

  it('uses the authoritative group order and preserves the list when reordering fails', async () => {
    const second = { ...group, id: 'g2', name: 'G2', order: 0 }
    vi.mocked(api.groups.list).mockResolvedValue([group, second])
    vi.mocked(api.groups.create).mockResolvedValue(group)
    vi.mocked(api.groups.update).mockResolvedValue({ ...group, name: 'Updated' })
    vi.mocked(api.groups.remove).mockResolvedValue(undefined)
    vi.mocked(api.groups.reorder).mockResolvedValue([
      { ...group, order: 0 },
      { ...second, order: 1 },
    ])
    const state = useGroupsStore.getState()
    await state.fetchGroups()
    expect(useGroupsStore.getState().groups[0]?.id).toBe('g2')
    await state.addGroup(group)
    await state.updateGroup('g1', { name: 'Updated' })
    await state.reorderGroups(['g1', 'g2'])
    expect(useGroupsStore.getState().groups.map((item) => item.id)).toEqual(['g1', 'g2'])
    vi.mocked(api.groups.reorder).mockRejectedValueOnce(new Error('stale group order'))
    await expect(state.reorderGroups(['g2', 'g1'])).rejects.toThrow('stale group order')
    expect(useGroupsStore.getState().groups.map((item) => item.id)).toEqual(['g1', 'g2'])
    await state.deleteGroup('g1')
  })

  it('covers node filters and CRUD', async () => {
    vi.mocked(api.nodes.listAll).mockResolvedValue([node])
    vi.mocked(api.nodes.create).mockResolvedValue(node)
    vi.mocked(api.nodes.update).mockResolvedValue({ ...node, enabled: false })
    vi.mocked(api.nodes.setEnabled).mockResolvedValue({ ids: ['n1'], enabled: true, updatedCount: 1 })
    vi.mocked(api.nodes.remove).mockResolvedValue(undefined)
    const state = useNodesStore.getState()
    const params = { search: 'N1', sourceId: 's1', protocol: 'trojan', country: 'US', enabled: true }
    await state.fetchNodes(params)
    expect(api.nodes.listAll).toHaveBeenCalledWith(params)
    await state.addNode(node)
    await state.updateNode('n1', { enabled: false })
    await state.setNodesEnabled(['n1'], false)
    expect(useNodesStore.getState().nodes.find(item => item.id === 'n1')?.enabled).toBe(true)
    await state.deleteNode('n1')
    expect(useNodesStore.getState().nodes).toEqual([])
    const failure = new Error('node list offline')
    vi.mocked(api.nodes.listAll).mockRejectedValueOnce(failure)
    await state.fetchNodes()
    expect(useNodesStore.getState().error).toBe(failure)
  })

  it('covers sorted rule CRUD, batch creation, and reordering', async () => {
    const second = { ...rule, id: 'r2', order: 0 }
    vi.mocked(api.rules.list).mockResolvedValue([rule, second])
    vi.mocked(api.rules.create).mockResolvedValue(rule)
    vi.mocked(api.rules.update).mockResolvedValue({ ...rule, payload: 'updated.example' })
    vi.mocked(api.rules.setEnabled).mockResolvedValue({ ids: ['r1'], enabled: false, updatedCount: 1 })
    vi.mocked(api.rules.batchCreate).mockResolvedValue([second])
    vi.mocked(api.rules.reorder).mockResolvedValue([
      { ...rule, order: 0 },
      { ...second, order: 1 },
    ])
    vi.mocked(api.rules.remove).mockResolvedValue(undefined)
    const state = useRulesStore.getState()
    await state.fetchRules()
    await state.addRule(rule)
    await state.updateRule('r1', { payload: 'updated.example' })
    await state.setRulesEnabled(['r1'], false)
    expect(useRulesStore.getState().rules.find(item => item.id === 'r1')?.enabled).toBe(false)
    await state.batchAddRules([rule])
    await state.reorderRules(['r1', 'r2'])
    expect(useRulesStore.getState().rules.map(item => item.id)).toEqual(['r1', 'r2'])
    await state.deleteRule('r1')
    expect(api.rules.reorder).toHaveBeenCalledWith(['r1', 'r2'])
  })

  it('preserves the current rule order when the reorder API fails', async () => {
    const second = { ...rule, id: 'r2', order: 0 }
    useRulesStore.setState({ rules: [second, rule] })
    vi.mocked(api.rules.reorder).mockRejectedValueOnce(new Error('stale order'))

    await expect(useRulesStore.getState().reorderRules(['r1', 'r2'])).rejects.toThrow('stale order')
    expect(useRulesStore.getState().rules.map(item => item.id)).toEqual(['r2', 'r1'])
  })

  it('tracks source create and refresh success/error results', async () => {
    const refresh = { sourceId: 's1', success: true, nodeCount: 1, addedCount: 1, removedCount: 0 }
    vi.mocked(api.sources.list).mockResolvedValue([source])
    vi.mocked(api.sources.create).mockResolvedValue({ source, refresh })
    vi.mocked(api.sources.import).mockResolvedValue({ source, refreshError: 'parse failed' })
    vi.mocked(api.sources.update).mockResolvedValue({ ...source, name: 'Updated' })
    vi.mocked(api.sources.remove).mockResolvedValue(undefined)
    vi.mocked(api.sources.refresh).mockResolvedValue(refresh)
    const state = useSourcesStore.getState()
    await state.fetchSources()
    await state.addSource({ url: 'https://example.com/sub' })
    await state.importSource({ content: 'node' })
    await state.updateSource('s1', { name: 'Updated' })
    await state.refreshSource('s1')
    expect(useSourcesStore.getState().refreshResults.s1).toEqual(refresh)
    vi.mocked(api.sources.refresh).mockRejectedValue(new Error('offline'))
    await expect(state.refreshSource('s1')).rejects.toThrow('offline')
    expect(useSourcesStore.getState().refreshErrors.s1).toBe('offline')
    await state.deleteSource('s1')
    const loadFailure = new Error('source list offline')
    vi.mocked(api.sources.list).mockRejectedValueOnce(loadFailure)
    await state.fetchSources()
    expect(useSourcesStore.getState().error).toBe(loadFailure)
  })
})

describe('settings store', () => {
  it('applies theme attributes and suppresses transitions across switch frame', async () => {
    const state = useSettingsStore.getState()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.classList.remove('theme-switching')

    state.applyTheme('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)

    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => resolve())
    })
    expect(document.documentElement.classList.contains('theme-switching')).toBe(false)

    state.applyTheme('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.classList.contains('theme-switching')).toBe(true)

    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => resolve())
    })
    expect(document.documentElement.classList.contains('theme-switching')).toBe(false)

    state.applyTheme('system')
    expect(document.documentElement).not.toHaveAttribute('data-theme')
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => resolve())
    })
    expect(document.documentElement.classList.contains('theme-switching')).toBe(false)
  })
})
