import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import {
  GLOBAL_NODE_OUTLET_GROUP_IDS,
  RULE_TARGET_FOUNDATION_GROUP_IDS,
} from '@uni-conf/shared'
import type { AppSettings, ProxyGroup } from '@uni-conf/types'
import i18n from '@/i18n'
import { Toaster } from '@/components/ui/Toast/Toaster'
import { Groups } from './Groups'

const mocks = vi.hoisted(() => ({
  fetchGroups: vi.fn(async () => undefined),
  addGroup: vi.fn(async () => undefined),
  updateGroup: vi.fn(async () => undefined),
  deleteGroup: vi.fn(async () => undefined),
  reorderGroups: vi.fn(async () => undefined),
  applySettings: vi.fn(),
  updateSettings: vi.fn(),
}))

const outlet = makeGroup(GLOBAL_NODE_OUTLET_GROUP_IDS[0]!, 'Node Select', false, [])
outlet.outletRef = 'global:node-select'
outlet.collectionIds = ['collection-1']
const groups: ProxyGroup[] = [
  makeGroup(RULE_TARGET_FOUNDATION_GROUP_IDS[0]!, 'PROXY', true, [outlet.id]),
  makeGroup('builtin-direct', 'DIRECT', true, []),
  outlet,
  makeGroup('builtin-ai', 'AI', true, [outlet.id]),
  makeGroup('custom-one', 'Custom One', false, []),
  makeGroup('custom-two', 'Custom Two', false, []),
]

const settings: AppSettings = {
  language: 'en',
  theme: 'system',
  unmatchedTrafficPolicy: 'proxy',
  routingPolicyScenarios: ['ai', 'development', 'streaming', 'diagnostics'],
  exportNodeNamingMode: 'smart',
  enableAutoRefresh: true,
  dnsRealIpDomains: [],
  autoRefreshInterval: 240,
  autoNodeGroupsEnabled: true,
  autoNodeGroupTypes: ['url-test'],
  autoNodeGroupIncludeFlag: true,
  routingOutletPreferences: {},
}

vi.mock('@/store/groups.store', () => ({
  useGroupsStore: () => ({ groups, loading: false, error: null, ...mocks }),
}))
vi.mock('@/store/settings.store', () => ({
  useSettingsStore: (selector?: (state: { applySettings: typeof mocks.applySettings }) => unknown) => {
    const state = {
      autoNodeGroupsEnabled: true,
      autoNodeGroupTypes: ['url-test'],
      autoNodeGroupIncludeFlag: true,
      applySettings: mocks.applySettings,
    }
    return selector ? selector(state) : state
  },
}))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    api: {
      ...actual.api,
      settings: {
        ...actual.api.settings,
        get: vi.fn(async () => settings),
        update: mocks.updateSettings,
      },
      remoteRuleSets: {
        ...actual.api.remoteRuleSets,
        list: vi.fn(async () => [
          {
            id: 'rs-ai-1',
            name: 'AI',
            url: 'https://example.com/ai.list',
            format: 'text',
            behavior: 'domain',
            sourceOverrides: {},
            targetGroupId: 'builtin-ai',
            updateInterval: 24,
            enabled: true,
            sortOrder: 10,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'rs-cn-1',
            name: 'China Domain',
            url: 'https://example.com/cn.list',
            format: 'text',
            behavior: 'domain',
            sourceOverrides: {},
            targetGroupId: 'builtin-direct',
            updateInterval: 24,
            enabled: true,
            sortOrder: 800,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ]),
      },
    },
  }
})

describe('Groups information hierarchy', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.updateSettings.mockResolvedValue(settings)
    void i18n.changeLanguage('en')
  })

  it('exposes business routing groups and default outlet selection cleanly', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Groups /></MemoryRouter>)

    const businessCards = await screen.findByRole('list')
    expect(within(businessCards).getAllByRole('listitem')).toHaveLength(3)
    expect(document.querySelector('details')).not.toBeInTheDocument()
    const outletSelect = screen.getByRole('combobox', { name: 'Default outlet' })
    await waitFor(() => expect(outletSelect).toBeEnabled())
    await user.selectOptions(outletSelect, 'global:node-select')
    await waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledWith({
      routingOutletPreferences: { 'builtin-ai': 'global:node-select' },
    }))
    expect(document.querySelector('[aria-pressed="true"]')).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: '1 rule sets' })).toHaveAttribute('href', '/rules?tab=sets&group=builtin-ai')
    expect(screen.getByRole('link', { name: 'View direct rules (1)' })).toHaveAttribute('href', '/rules?tab=sets&group=builtin-direct')
  })

  it('hides health-check fields when creating a select group and shows them for url-test', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Groups /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'Add Custom Policy Group' }))
    expect(screen.queryByRole('textbox', { name: 'Test URL' })).not.toBeInTheDocument()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'url-test')
    expect(screen.getByRole('textbox', { name: 'Test URL' })).toBeInTheDocument()
  })

  it('keeps the edit dialog open and shows the write error when saving fails', async () => {
    const user = userEvent.setup()
    mocks.updateGroup.mockRejectedValueOnce(new Error('group update failed'))
    render(<MemoryRouter><Groups /></MemoryRouter>)

    await user.click((await screen.findAllByRole('button', { name: 'Edit' }))[0]!)
    await user.clear(screen.getByRole('textbox', { name: 'Name' }))
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Changed')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('group update failed')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Type' })).toBeInTheDocument()
  })

  it('preserves the visible order and reports a reorder failure', async () => {
    const user = userEvent.setup()
    mocks.reorderGroups.mockRejectedValueOnce(new Error('stale group order'))
    render(<MemoryRouter><Groups /><Toaster /></MemoryRouter>)

    await user.click((await screen.findAllByTitle('Move down'))[0]!)

    expect(await screen.findByRole('alert')).toHaveTextContent('stale group order')
    expect(screen.getByText('Custom One')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete Custom One' })).toBeInTheDocument()
  })

  it('preserves a changed custom policy when discard is cancelled', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Groups /></MemoryRouter>)

    await user.click((await screen.findAllByRole('button', { name: 'Edit' }))[0]!)
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'Draft Policy')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    const editor = screen.getByRole('dialog', { name: 'Edit' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(editor).getByRole('alert')).toHaveTextContent('Unsaved changes')
    expect(name).toHaveValue('Draft Policy')
    await user.click(within(editor).getByRole('button', { name: 'Continue editing' }))
  })
})

function makeGroup(id: string, name: string, isBuiltin: boolean, groupIds: string[]): ProxyGroup {
  return {
    id, name, type: 'select', collectionIds: [], groupIds, builtins: [], enabled: true, order: 1,
    isBuiltin, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}
