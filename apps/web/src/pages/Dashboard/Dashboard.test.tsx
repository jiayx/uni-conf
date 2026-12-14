import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { Dashboard } from './Dashboard'
import { api } from '@/lib/api'
import i18n from '@/i18n'
import type { DashboardStats } from '@uni-conf/types'

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    api: {
      ...actual.api,
      dashboard: { stats: vi.fn() },
      sources: {
        ...actual.api.sources,
        create: vi.fn(),
        list: vi.fn(),
        refresh: vi.fn(),
      },
    },
  }
})

const stats: DashboardStats = {
  sourceCount: 1,
  nodeCount: 4,
  enabledNodeCount: 2,
  collectionCount: 1,
  groupCount: 1,
  ruleCount: 1,
  enabledRemoteRuleSetCount: 3,
  exportConfigCount: 1,
  defaultExportToken: 'token-1',
  defaultExportName: 'UniConf',
  defaultExportFormat: 'mihomo',
  defaultExportEnabled: true,
  unmatchedTrafficPolicy: 'proxy',
  activeScenarioCount: 2,
  sources: [
    {
      id: 'src-1',
      name: 'Primary Airport',
      type: 'url',
      enabled: true,
      nodeCount: 4,
      lastUpdated: '2026-07-18T02:00:00.000Z',
    },
  ],
}

describe('Dashboard', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    window.sessionStorage.clear()
    await i18n.changeLanguage('en')
    vi.mocked(api.dashboard.stats).mockResolvedValue(stats)
  })

  it('copies the universal configuration link and links to all export options', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    render(<MemoryRouter><Dashboard /></MemoryRouter>)
    await user.click(await screen.findByRole('button', { name: 'Copy subscription link' }))
    expect(writeText).toHaveBeenLastCalledWith('http://localhost:3000/sub/token-1')
    expect(screen.getByRole('link', { name: 'More export options' })).toHaveAttribute('href', '/export')
    expect(screen.queryByText(/token-1/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'QR code' }))
    expect(screen.getByRole('dialog', { name: 'UniConf Subscription QR Code' })).toBeInTheDocument()
    expect(screen.getByTitle('Subscription URL QR code')).toBeInTheDocument()
    writeText.mockRestore()
  })

  it('hides subscription actions when the default profile is paused', async () => {
    vi.mocked(api.dashboard.stats).mockResolvedValue({ ...stats, defaultExportEnabled: false })
    render(<MemoryRouter><Dashboard /></MemoryRouter>)
    expect(await screen.findByText('The default public subscription link is paused.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy subscription link' })).not.toBeInTheDocument()
  })

  it('shows only persisted actionable failures', async () => {
    vi.mocked(api.dashboard.stats).mockResolvedValue({
      ...stats,
      sourceRefreshFailureCount: 2,
    })
    render(<MemoryRouter><Dashboard /></MemoryRouter>)

    expect(await screen.findByText('Subscription refresh failures: 2')).toBeInTheDocument()
  })

  it('renders an inline setup card instead of quick export when no data exists', async () => {
    vi.mocked(api.dashboard.stats).mockResolvedValue({
      ...stats,
      sourceCount: 0,
      nodeCount: 0,
      enabledNodeCount: 0,
    })
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: 'Add a subscription' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start setup' })).toBeDisabled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByText('Quick Export')).not.toBeInTheDocument()
    expect(api.dashboard.stats).toHaveBeenCalledTimes(1)
  })

  it('links metric tiles to their corresponding pages, renders compact panels, and exposes quick shortcuts', async () => {
    vi.mocked(api.dashboard.stats).mockResolvedValue({
      ...stats,
      sources: [
        ...stats.sources!,
        {
          id: 'src-2',
          name: 'Backup Sub',
          type: 'url',
          enabled: false,
          nodeCount: 0,
        },
        {
          id: 'src-3',
          name: 'Broken Sub',
          type: 'url',
          enabled: true,
          nodeCount: 2,
          lastRefreshError: 'timeout',
        },
      ],
    })
    render(<MemoryRouter><Dashboard /></MemoryRouter>)

    expect(await screen.findByRole('link', { name: /Active Nodes/ })).toHaveAttribute('href', '/nodes')
    expect(screen.getByRole('link', { name: /Sources/ })).toHaveAttribute('href', '/sources')
    expect(screen.getByRole('link', { name: /Node Groups/ })).toHaveAttribute('href', '/collections')
    expect(screen.getByRole('link', { name: /Routing Policy/ })).toHaveAttribute('href', '/groups')
    expect(screen.getByRole('link', { name: /Rules/ })).toHaveAttribute('href', '/rules')
    expect(screen.getByRole('link', { name: 'Manage all' })).toHaveAttribute('href', '/sources')
    expect(screen.getByRole('link', { name: 'Configure' })).toHaveAttribute('href', '/groups')
    expect(screen.getByRole('link', { name: 'UniConf' })).toHaveAttribute('href', '/export')
    expect(screen.getByText('Primary Airport')).toBeInTheDocument()
    expect(screen.getByText('Disabled')).toBeInTheDocument()
    expect(screen.getByText('Error')).toBeInTheDocument()
    expect(screen.getByText('Default proxy')).toBeInTheDocument()
    expect(screen.getByText('2 active')).toBeInTheDocument()
    expect(screen.getByText('1 rules / 3 rule sets')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh subscriptions' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add rule' })).toBeInTheDocument()
  })

  it('refreshes enabled non-manual subscriptions from the header shortcut', async () => {
    const user = userEvent.setup()
    vi.mocked(api.sources.list).mockResolvedValue([
      {
        id: 'src-1',
        name: 'Primary',
        type: 'url',
        url: 'https://example.com/sub',
        format: 'mihomo',
        enabled: true,
        nodeCount: 5,
        tags: [],
        groups: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'src-manual',
        name: 'Manual',
        type: 'manual',
        format: 'raw',
        enabled: true,
        nodeCount: 1,
        tags: [],
        groups: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ])
    vi.mocked(api.sources.refresh).mockResolvedValue({
      sourceId: 'src-1',
      success: true,
      nodeCount: 5,
      addedCount: 0,
      updatedCount: 5,
      removedCount: 0,
    })

    render(<MemoryRouter><Dashboard /></MemoryRouter>)
    await user.click(await screen.findByRole('button', { name: 'Refresh subscriptions' }))

    expect(api.sources.refresh).toHaveBeenCalledTimes(1)
    expect(api.sources.refresh).toHaveBeenCalledWith('src-1')
    expect(api.dashboard.stats).toHaveBeenCalledTimes(2)
  })
})
