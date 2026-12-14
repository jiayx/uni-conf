import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { Sources } from './Sources'
import { Toaster } from '@/components/ui/Toast/Toaster'
import { api, ApiError } from '@/lib/api'
import i18n from '@/i18n'
import { MAX_SOURCE_CONTENT_BYTES } from '@uni-conf/shared'
import type { ProxySource } from '@uni-conf/types'

const store = vi.hoisted(() => ({
  sources: [] as ProxySource[],
  error: null as unknown | null,
  fetchSources: vi.fn(async () => undefined),
  addSource: vi.fn(),
  importSource: vi.fn(),
  updateSource: vi.fn(),
  deleteSource: vi.fn(),
  refreshSource: vi.fn(),
}))

vi.mock('@/store/sources.store', () => ({
  useSourcesStore: () => ({
    sources: store.sources, loading: false, error: store.error, refreshResults: {}, refreshErrors: {},
    fetchSources: store.fetchSources,
    addSource: store.addSource,
    importSource: store.importSource,
    updateSource: store.updateSource,
    deleteSource: store.deleteSource,
    refreshSource: store.refreshSource,
  }),
}))

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    api: {
      ...actual.api,
      sources: {
        ...actual.api.sources,
        previewImport: vi.fn(),
      },
    },
  }
})

describe('Sources import flow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    store.sources = []
    store.error = null
    void i18n.changeLanguage('en')
  })

  it('only enables source creation after detecting a valid subscription URL', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /></MemoryRouter>)

    const addButtons = screen.getAllByRole('button', { name: 'Add URL' })
    await user.click(addButtons[0]!)

    const input = screen.getByRole('textbox', { name: 'Subscription URL' })
    const submit = screen.getByRole('button', { name: 'Save and Generate' })
    expect(submit).toBeDisabled()

    await user.type(input, 'not a subscription')
    expect(submit).toBeDisabled()

    await user.type(input, '\nhttps://example.com/sub')
    expect(submit).toBeEnabled()
  })

  it('fills the optional source name from a single subscription URL name parameter', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /></MemoryRouter>)

    await user.click(screen.getAllByRole('button', { name: 'Add URL' })[0]!)
    await user.type(
      screen.getByRole('textbox', { name: 'Subscription URL' }),
      'https://api0.bigmelook.com/BigME/Subscription/api/v1/client/subscribe?token=secret&name=BigME.Pro',
    )
    await user.click(screen.getByText('Advanced options'))

    expect(screen.getByRole('textbox', { name: 'Name (optional)' })).toHaveValue('BigME.Pro')
  })

  it('previews nodes before committing the import', async () => {
    vi.mocked(api.sources.previewImport).mockResolvedValue({
      detectedFormat: 'mihomo',
      nodeCount: 1,
      excludedCount: 0,
      nodes: [{ name: 'HK 01', protocol: 'trojan', server: 'hk.example.com', port: 443, tags: [] }],
    })
    store.importSource.mockResolvedValue({
      source: { id: 's1' }, refresh: { success: true },
    })
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /><Toaster /></MemoryRouter>)

    await user.click(screen.getByRole('button', { name: 'Import Config' }))
    await user.type(screen.getByPlaceholderText(/Paste Clash\/Mihomo YAML/), `proxies:\n  - name: HK 01`)
    await user.click(screen.getByRole('button', { name: 'Preview Import' }))

    expect(await screen.findByText('Import Preview')).toBeInTheDocument()
    expect(screen.getByText(/Detected mihomo: 1 importable nodes/)).toBeInTheDocument()
    expect(screen.getByText('HK 01')).toBeInTheDocument()
    expect(store.importSource).not.toHaveBeenCalled()

    await user.click(screen.getByRole('checkbox', { name: /Only import nodes marked New/ }))
    await user.click(screen.getByRole('button', { name: 'Confirm Import' }))
    expect(store.importSource).toHaveBeenCalledOnce()
    expect(store.importSource).toHaveBeenCalledWith(expect.objectContaining({
      nodeImportMode: 'new-only',
    }))
    expect(await screen.findByRole('status')).toHaveTextContent('Configuration imported successfully.')
  })

  it('reports toggle failures without changing the visible source state', async () => {
    store.sources = [makeSource()]
    store.updateSource.mockRejectedValueOnce(new ApiError('source update failed', 409, 'source_conflict', 'request-source-1'))
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /><Toaster /></MemoryRouter>)

    await user.click(screen.getByRole('switch', { name: 'Airport' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('source update failed')
    expect(alert).toHaveTextContent('source_conflict · request-source-1')
    expect(screen.getByText('Enabled')).toBeInTheDocument()
    expect(store.updateSource).toHaveBeenCalledWith('source-1', { enabled: false })
  })

  it('can enable a disabled source without blocking manual refresh', async () => {
    store.sources = [{ ...makeSource(), enabled: false }]
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /></MemoryRouter>)

    expect(screen.getByText('Disabled')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh Airport' })).toBeEnabled()
    await user.click(screen.getByRole('switch', { name: 'Airport' }))

    expect(store.updateSource).toHaveBeenCalledWith('source-1', { enabled: true })
    expect(store.refreshSource).not.toHaveBeenCalled()
  })

  it('presents an imported config as a managed local source', async () => {
    store.sources = [{
      ...makeSource(),
      id: 'imported-1',
      name: 'Imported Profile',
      type: 'clipboard',
      url: undefined,
      format: 'mihomo',
    }]
    render(<MemoryRouter><Sources /></MemoryRouter>)

    expect(await screen.findByText('Imported Profile')).toBeInTheDocument()
    expect(screen.getByText('Imported config')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete Imported Profile' })).toBeInTheDocument()
  })

  it('opens a URL-addressable refresh-failure view and can return to all sources', async () => {
    store.sources = [
      makeSource(),
      {
        ...makeSource(),
        id: 'source-failed',
        name: 'Failed Airport',
        lastRefreshError: 'upstream timeout',
      },
    ]
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/sources?attention=refresh']}>
        <Sources />
      </MemoryRouter>,
    )

    expect(screen.getByText('Showing refresh failures')).toBeInTheDocument()
    expect(screen.getByText('Subscription sources needing attention: 1.')).toBeInTheDocument()
    expect(screen.getByText('Failed Airport')).toBeInTheDocument()
    expect(screen.queryByText('Airport')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Show all sources' }))

    expect(screen.getByText('Airport')).toBeInTheDocument()
    expect(screen.getByText('Failed Airport')).toBeInTheDocument()
    expect(screen.queryByText('Showing refresh failures')).not.toBeInTheDocument()
  })

  it('explains when a deep-linked refresh-failure view has no remaining issues', async () => {
    store.sources = [makeSource()]
    render(
      <MemoryRouter initialEntries={['/sources?attention=refresh']}>
        <Sources />
      </MemoryRouter>,
    )

    expect(await screen.findByText('No refresh failures')).toBeInTheDocument()
    expect(screen.getByText('All current subscription sources are free of stored refresh errors.')).toBeInTheDocument()
  })

  it('keeps source fields available when editing or post-edit refresh fails', async () => {
    store.sources = [makeSource()]
    store.updateSource.mockResolvedValueOnce(undefined)
    store.refreshSource.mockRejectedValueOnce(new Error('upstream 502'))
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /></MemoryRouter>)

    await user.click(screen.getByRole('button', { name: 'Edit Airport' }))
    await user.clear(screen.getByRole('textbox', { name: 'Subscription URL' }))
    await user.type(screen.getByRole('textbox', { name: 'Subscription URL' }), 'https://new.example/sub')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('upstream 502')
    expect(screen.getByRole('dialog', { name: 'Edit - Airport' })).toBeInTheDocument()
  })

  it('protects edited subscription fields from an accidental close', async () => {
    store.sources = [makeSource()]
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /></MemoryRouter>)

    await user.click(screen.getByRole('button', { name: 'Edit Airport' }))
    const url = screen.getByRole('textbox', { name: 'Subscription URL' })
    await user.clear(url)
    await user.type(url, 'https://new.example/sub')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    const editor = screen.getByRole('dialog', { name: 'Edit - Airport' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(editor).getByRole('alert')).toHaveTextContent('Unsaved changes')
    expect(url).toHaveValue('https://new.example/sub')
    await user.click(within(editor).getByRole('button', { name: 'Continue editing' }))
  })

  it('keeps a refresh warning visible after closing the import modal', async () => {
    vi.mocked(api.sources.previewImport).mockResolvedValue({
      detectedFormat: 'mihomo',
      nodeCount: 1,
      excludedCount: 0,
      nodes: [{ name: 'Node', protocol: 'trojan', server: 'node.example.com', port: 443, tags: [] }],
    })
    store.importSource.mockResolvedValue({
      source: { id: 's1' },
      refreshError: 'simulated parse warning',
    })
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /><Toaster /></MemoryRouter>)

    await user.click(screen.getByRole('button', { name: 'Import Config' }))
    await user.type(screen.getByPlaceholderText(/Paste Clash\/Mihomo YAML/), 'proxies:\n  - name: Node')
    await user.click(screen.getByRole('button', { name: 'Preview Import' }))
    await user.click(await screen.findByRole('button', { name: 'Confirm Import' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(await screen.findByRole('status')).toHaveTextContent('simulated parse warning')
  })

  it('rejects an oversized uploaded config before reading the file', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /></MemoryRouter>)
    await user.click(screen.getByRole('button', { name: 'Import Config' }))
    const text = vi.fn(async () => 'must not be read')
    const oversizedFile = { name: 'huge.yaml', size: MAX_SOURCE_CONTENT_BYTES + 1, text } as unknown as File
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!

    fireEvent.change(input, { target: { files: [oversizedFile] } })

    expect(await screen.findByText('Config content must not exceed 4 MiB.')).toBeInTheDocument()
    expect(text).not.toHaveBeenCalled()
    expect(api.sources.previewImport).not.toHaveBeenCalled()
  })

  it('refreshes all enabled URL sources from the Refresh all button', async () => {
    store.sources = [
      makeSource(),
      { ...makeSource(), id: 'source-2', name: 'Airport 2', enabled: false },
    ]
    store.refreshSource.mockResolvedValue({ sourceId: 'source-1', success: true, nodeCount: 2, addedCount: 0, removedCount: 0 })
    const user = userEvent.setup()
    render(<MemoryRouter><Sources /></MemoryRouter>)

    await user.click(screen.getByRole('button', { name: 'Refresh all' }))
    expect(store.refreshSource).toHaveBeenCalledTimes(1)
    expect(store.refreshSource).toHaveBeenCalledWith('source-1')
  })
})

function makeSource(): ProxySource {
  return {
    id: 'source-1',
    name: 'Airport',
    type: 'url',
    url: 'https://example.com/sub',
    format: 'auto',
    enabled: true,
    nodeCount: 2,
    updateInterval: 0,
    tags: [],
    groups: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}
