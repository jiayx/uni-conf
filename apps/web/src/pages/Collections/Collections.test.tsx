import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import type { AppSettings, NodeCollectionSummary } from '@uni-conf/types'
import {
  AUTO_NODE_GROUP_PREFIX,
  DEFAULT_NODE_POOL_COLLECTION_ID,
  DEFAULT_NODE_POOL_PREFIX,
} from '@uni-conf/shared'
import i18n from '@/i18n'
import { Collections } from './Collections'

const mocks = vi.hoisted(() => ({
  fetchCollections: vi.fn(async () => undefined),
  fetchGroups: vi.fn(async () => undefined),
  fetchNodes: vi.fn(async () => undefined),
  fetchSources: vi.fn(async () => undefined),
  previewCollection: vi.fn(async () => []),
  deleteCollection: vi.fn(async () => undefined),
  getSettings: vi.fn(async () => ({
    language: 'en',
    theme: 'system',
    unmatchedTrafficPolicy: 'proxy',
    routingPolicyScenarios: ['ai'],
    exportNodeNamingMode: 'smart',
    dnsRealIpDomains: [],
    enableAutoRefresh: true,
    autoRefreshInterval: 240,
    autoNodeGroupsEnabled: true,
    autoNodeGroupTypes: ['url-test'],
    autoNodeGroupIncludeFlag: true,
  } as AppSettings)),
  updateSettings: vi.fn(async () => ({
    language: 'en',
    theme: 'system',
    unmatchedTrafficPolicy: 'proxy',
    routingPolicyScenarios: ['ai'],
    exportNodeNamingMode: 'smart',
    dnsRealIpDomains: [],
    enableAutoRefresh: true,
    autoRefreshInterval: 240,
    autoNodeGroupsEnabled: true,
    autoNodeGroupTypes: ['url-test', 'select'],
    autoNodeGroupIncludeFlag: true,
  } as AppSettings)),
  updateWithGroup: vi.fn(async () => ({
    collection: { id: 'manual-1' },
    group: {},
  })),
}))

const collections: NodeCollectionSummary[] = [
  makeCollection('auto-hk', 'HK Auto', 3, `${AUTO_NODE_GROUP_PREFIX} country:HK:url-test`),
  makeCollection('auto-jp', 'JP Auto', 5, `${AUTO_NODE_GROUP_PREFIX} country:JP:url-test`),
  makeCollection(DEFAULT_NODE_POOL_COLLECTION_ID, 'Default Node Pool', 8, DEFAULT_NODE_POOL_PREFIX),
  makeCollection('manual-1', 'Work Nodes', 2),
]

vi.mock('@/store/collections.store', () => ({
  useCollectionsStore: () => ({
    collections, previews: {}, loading: false, error: null,
    fetchCollections: mocks.fetchCollections,
    deleteCollection: mocks.deleteCollection,
    previewCollection: mocks.previewCollection,
  }),
}))
vi.mock('@/store/groups.store', () => ({ useGroupsStore: () => ({ groups: [], fetchGroups: mocks.fetchGroups }) }))
vi.mock('@/store/nodes.store', () => ({ useNodesStore: Object.assign(() => ({ nodes: [], loading: false, fetchNodes: mocks.fetchNodes }), { getState: () => ({ nodes: [] }) }) }))
vi.mock('@/store/sources.store', () => ({ useSourcesStore: () => ({ sources: [], fetchSources: mocks.fetchSources }) }))
vi.mock('@/store/settings.store', () => ({
  useSettingsStore: () => ({
    autoNodeGroupsEnabled: true,
    autoNodeGroupTypes: ['url-test'],
    autoNodeGroupIncludeFlag: true,
    applySettings: vi.fn(),
  }),
}))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    api: {
      ...actual.api,
      settings: {
        ...actual.api.settings,
        get: mocks.getSettings,
        update: mocks.updateSettings,
      },
      collections: {
        ...actual.api.collections,
        updateWithGroup: mocks.updateWithGroup,
      },
    },
  }
})

describe('Collections node previews', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    void i18n.changeLanguage('en')
  })

  it('loads every node group preview only after expansion', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Collections /></MemoryRouter>)

    expect(mocks.previewCollection).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Toggle node preview for HK Auto' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Toggle node preview for Work Nodes' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Toggle node preview for HK Auto' })).toHaveTextContent('3 nodesExpand')

    await user.click(screen.getByRole('button', { name: 'Toggle node preview for Work Nodes' }))
    await waitFor(() => expect(mocks.previewCollection).toHaveBeenCalledWith('manual-1'))
    expect(screen.getByRole('button', { name: 'Toggle node preview for Work Nodes' })).toHaveTextContent('2 nodesCollapse')
    expect(mocks.previewCollection).not.toHaveBeenCalledWith('auto-jp')

    await user.click(screen.getByRole('button', { name: 'Toggle node preview for Default Node Pool' }))
    await waitFor(() => expect(mocks.previewCollection).toHaveBeenCalledWith(DEFAULT_NODE_POOL_COLLECTION_ID))
    expect(screen.getByRole('button', { name: 'Toggle node preview for Default Node Pool' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('keeps the edit dialog and original values available when atomic save fails', async () => {
    const user = userEvent.setup()
    mocks.updateWithGroup.mockRejectedValueOnce(new Error('atomic node group save failed'))
    render(<MemoryRouter><Collections /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    await user.clear(screen.getByRole('textbox', { name: 'Name' }))
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Changed Work Nodes')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('atomic node group save failed')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Changed Work Nodes')
    expect(mocks.updateWithGroup).toHaveBeenCalledWith(
      'manual-1',
      expect.objectContaining({ name: 'Changed Work Nodes' }),
      'url-test',
    )
  })

  it('localizes summaries and exposes accessible names for dynamic filter controls', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Collections /></MemoryRouter>)

    expect((await screen.findAllByText('All sources · Sort: By Country · Dedup: By Name')).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('group', { name: 'Specific Nodes' })).toBeInTheDocument()
    expect(screen.queryByText('指定节点')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add Filter' }))
    expect(screen.getByRole('group', { name: 'Filter 1' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Enable filter 1' })).toBeChecked()
    expect(screen.getByRole('combobox', { name: 'Field for filter 1' })).toHaveDisplayValue('Name')
    expect(screen.getByRole('combobox', { name: 'Operator for filter 1' })).toHaveDisplayValue('Contains')
    expect(screen.getByRole('textbox', { name: 'Value for filter 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove filter 1' })).toBeInTheDocument()
  })

  it('preserves changed node-group fields when discard is cancelled', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Collections /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'Draft Work Nodes')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    const editor = screen.getByRole('dialog', { name: 'Edit' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(editor).getByRole('alert')).toHaveTextContent('Unsaved changes')
    expect(name).toHaveValue('Draft Work Nodes')
    await user.click(within(editor).getByRole('button', { name: 'Continue editing' }))
  })

  it('re-fetches expanded auto group previews after toggling auto group types', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Collections /></MemoryRouter>)

    const hkToggle = await screen.findByRole('button', { name: 'Toggle node preview for HK Auto' })
    await user.click(hkToggle)
    await waitFor(() => expect(mocks.previewCollection).toHaveBeenCalledTimes(1))
    expect(mocks.previewCollection).toHaveBeenCalledWith('auto-hk')

    const manualSelectCheckbox = screen.getByRole('checkbox', { name: 'Manual Select' })
    await waitFor(() => expect(manualSelectCheckbox).toBeEnabled())
    await user.click(manualSelectCheckbox)

    await waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(mocks.previewCollection).toHaveBeenCalledTimes(2))
    expect(mocks.previewCollection).toHaveBeenLastCalledWith('auto-hk')
  })

  it('matches preview skeleton row count to collection nodeCount while loading', async () => {
    const user = userEvent.setup()
    let resolvePreview: () => void = () => {}
    mocks.previewCollection.mockImplementationOnce(
      () => new Promise(resolve => { resolvePreview = () => resolve([]) }),
    )
    collections[3] = makeCollection('manual-1', 'Work Nodes', 1)
    try {
      render(<MemoryRouter><Collections /></MemoryRouter>)

      await user.click(await screen.findByRole('button', { name: 'Toggle node preview for Work Nodes' }))
      const panel = document.getElementById('collection-preview-manual-1')!
      expect(within(panel).getByRole('table')).toBeInTheDocument()
      expect(panel.querySelectorAll('tbody tr')).toHaveLength(1)
      expect(within(panel).queryByText('No nodes match this group.')).not.toBeInTheDocument()
      resolvePreview()
      await waitFor(() => expect(within(panel).getByText('No nodes match this group.')).toBeInTheDocument())
    } finally {
      collections[3] = makeCollection('manual-1', 'Work Nodes', 2)
    }
  })

  it('opens auto scope configuration without duplicating header button or type/flag toggles', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Collections /></MemoryRouter>)

    expect(screen.queryByRole('button', { name: 'Auto Generate' })).not.toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: 'Configure countries & tags' }))
    const dialog = await screen.findByRole('dialog', { name: 'Configure countries & tags' })
    expect(within(dialog).queryByRole('checkbox', { name: 'URL Test' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox', { name: 'Manual Select' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox', { name: /flag emoji/i })).not.toBeInTheDocument()
    expect(within(dialog).getByText('Recognized Countries/Regions')).toBeInTheDocument()
    expect(within(dialog).getByText('Recognized Tag Pools')).toBeInTheDocument()
  })
})

function makeCollection(id: string, name: string, nodeCount: number, notes?: string): NodeCollectionSummary {
  return {
    id, name, sourceIds: [], nodeIds: [], filters: [], dedup: 'name', sort: 'country',
    enabled: true, nodeCount, notes, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}
