import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { RemoteRuleSets } from './RemoteRuleSets'
import { Toaster } from '@/components/ui/Toast/Toaster'
import { api, ApiError } from '@/lib/api'
import i18n from '@/i18n'
import { useSettingsStore } from '@/store/settings.store'

const groupStore = vi.hoisted(() => ({
  fetchGroups: vi.fn(async () => undefined),
  groups: [{
    id: 'builtin-proxy', name: 'PROXY', type: 'select', collectionIds: [], groupIds: [], builtins: [],
    enabled: true, order: 0, isBuiltin: true,
  }],
}))

vi.mock('@/store/groups.store', () => ({
  useGroupsStore: () => groupStore,
}))

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    api: {
      ...actual.api,
      settings: {
        ...actual.api.settings,
        get: vi.fn(),
      },
      sources: {
        ...actual.api.sources,
        list: vi.fn(),
        listRuleSets: vi.fn(),
      },
      remoteRuleSets: {
        ...actual.api.remoteRuleSets,
        list: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        remove: vi.fn(),
      },
      ruleSetCatalogs: {
        ...actual.api.ruleSetCatalogs,
        getQuixotic: vi.fn(),
        refresh: vi.fn(),
      },
    },
  }
})

describe('RemoteRuleSets content validation', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    useSettingsStore.setState({
      unmatchedTrafficPolicy: 'proxy',
    })
    vi.mocked(api.settings.get).mockResolvedValue(useSettingsStore.getState())
    await i18n.changeLanguage('en')
    groupStore.groups.splice(0, groupStore.groups.length, {
      id: 'builtin-proxy', name: 'PROXY', type: 'select', collectionIds: [], groupIds: [], builtins: [],
      enabled: true, order: 0, isBuiltin: true,
    })
    vi.mocked(api.remoteRuleSets.list).mockResolvedValue([{
      id: 'custom-domains',
      name: 'Custom Domains',
      url: 'https://example.com/domains.list',
      format: 'text',
      behavior: 'domain',
      sourceOverrides: {},
      targetGroupId: 'builtin-proxy',
      updateInterval: 24,
      enabled: true,
      sortOrder: 500,
      createdAt: '2026-07-14T00:00:00.000Z',
      updatedAt: '2026-07-14T00:00:00.000Z',
    }])
    vi.mocked(api.sources.list).mockResolvedValue([])
    vi.mocked(api.sources.listRuleSets).mockResolvedValue([])
    vi.mocked(api.ruleSetCatalogs.getQuixotic).mockResolvedValue({
      id: 'quixotic',
      name: 'Quixotic',
      repositoryUrl: 'https://github.com/QuixoticHeart/rule-set',
      branch: 'ruleset',
      syncedAt: '2026-07-28T00:00:00.000Z',
      items: [],
    })
    vi.mocked(api.ruleSetCatalogs.refresh).mockResolvedValue({
      schemaVersion: 1,
      generatedAt: '2026-07-29T00:00:00.000Z',
      catalogs: [{
        id: 'quixotic',
        name: 'Quixotic',
        repositoryUrl: 'https://github.com/QuixoticHeart/rule-set',
        branch: 'ruleset',
        syncedAt: '2026-07-29T00:00:00.000Z',
        items: [{
          id: 'ai',
          name: 'AI',
          provisioning: 'scenario',
          sortOrder: 100,
          sources: [{
            sourceId: 'mihomo',
            url: 'https://raw.githubusercontent.com/QuixoticHeart/rule-set/refs/heads/ruleset/meta/ai.list',
            format: 'mihomo',
            behavior: 'classical',
            default: true,
            nativeFor: ['mihomo'],
          }],
        }],
      }],
    })
  })

  it('blocks repeated toggles while saving and preserves the state on failure', async () => {
    let rejectUpdate!: (error: Error) => void
    vi.mocked(api.remoteRuleSets.update).mockImplementationOnce(() => new Promise((_, reject) => {
      rejectUpdate = reject
    }))
    const user = userEvent.setup()
    render(<MemoryRouter><RemoteRuleSets /><Toaster /></MemoryRouter>)

    const toggle = await screen.findByRole('switch', { name: 'Custom Domains' })
    toggle.focus()
    await user.keyboard(' ')
    expect(toggle).toBeDisabled()
    expect(toggle).toBeChecked()
    await user.click(toggle)
    expect(api.remoteRuleSets.update).toHaveBeenCalledExactlyOnceWith('custom-domains', { enabled: false })

    rejectUpdate(new Error('Update failed'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Update failed')
    expect(toggle).toBeEnabled()
    expect(toggle).toBeChecked()
  })

  it('preserves a changed supplemental rule set when discard is cancelled', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><RemoteRuleSets /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'Draft Domains')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    const editor = screen.getByRole('dialog', { name: 'Edit Supplemental Rule Set' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(editor).getByRole('alert')).toHaveTextContent('Unsaved changes')
    expect(name).toHaveValue('Draft Domains')
    await user.click(within(editor).getByRole('button', { name: 'Continue editing' }))
  })

  it('sends an explicit empty value when clearing existing notes', async () => {
    vi.mocked(api.remoteRuleSets.list).mockResolvedValue([{
      ...(await api.remoteRuleSets.list())[0]!,
      notes: 'Remove this note',
    }])
    vi.mocked(api.remoteRuleSets.update).mockImplementation(async (id, patch) => ({
      ...(await api.remoteRuleSets.list())[0]!,
      ...patch,
      id,
    }))
    const user = userEvent.setup()
    render(<MemoryRouter><RemoteRuleSets /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    await user.clear(screen.getByRole('textbox', { name: 'Notes' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(api.remoteRuleSets.update).toHaveBeenCalledWith('custom-domains', expect.objectContaining({ notes: '' }))
  })

  it('overrides and restores the target of a system-managed rule set', async () => {
    const managed = {
      ...makeRuleSet('managed-streaming', 'Managed Streaming', 'builtin-streaming', 'mihomo'),
      presetSource: 'quixotic' as const,
      presetId: 'netflix',
      defaultTargetGroupId: 'builtin-streaming',
    }
    vi.mocked(api.remoteRuleSets.list).mockResolvedValue([managed])
    groupStore.groups.splice(
      0,
      groupStore.groups.length,
      {
        id: 'builtin-proxy', name: 'PROXY', type: 'select', collectionIds: [], groupIds: [], builtins: [],
        enabled: true, order: 0, isBuiltin: true,
      },
      {
        id: 'builtin-streaming', name: 'Streaming', type: 'select', collectionIds: [], groupIds: [], builtins: [],
        enabled: true, order: 1, isBuiltin: true,
      },
    )
    vi.mocked(api.remoteRuleSets.update).mockImplementation(async (_id, patch) => ({
      ...managed,
      targetOverrideGroupId: patch.targetOverrideGroupId,
      targetGroupId: patch.targetOverrideGroupId || managed.targetGroupId,
    }))
    const user = userEvent.setup()
    render(<MemoryRouter><RemoteRuleSets /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'Change target' }))
    const target = screen.getByRole('combobox', { name: 'New destination' })
    expect(within(target).getByRole('option', { name: 'Follow system: Streaming' })).toHaveValue('')
    await user.selectOptions(target, 'builtin-proxy')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(api.remoteRuleSets.update).toHaveBeenCalledWith('managed-streaming', {
      targetOverrideGroupId: 'builtin-proxy',
    })
    expect(await screen.findByText('System default Streaming · Current PROXY')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Change target' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'New destination' }), '')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(api.remoteRuleSets.update).toHaveBeenLastCalledWith('managed-streaming', {
      targetOverrideGroupId: null,
    })
    await waitFor(() => {
      expect(screen.queryByText('System default Streaming · Current PROXY')).not.toBeInTheDocument()
    })
  })

  it('refreshes the runtime Quixotic rule-set catalog on demand', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><RemoteRuleSets /><Toaster /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'Refresh Catalog' }))
    expect(api.ruleSetCatalogs.refresh).toHaveBeenCalledOnce()
    expect(await screen.findByRole('status')).toHaveTextContent('Synced latest rule catalog from GitHub (1 items).')
  })

  it('discovers subscription rule-set URLs with Copy URL and 1-click Fill', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    vi.mocked(api.sources.list).mockResolvedValue([{
      id: 'source-1',
      name: 'Full Config',
      type: 'url',
      url: 'https://subscription.example.com/config.yaml',
      format: 'mihomo',
      enabled: true,
      nodeCount: 3,
      tags: [],
      groups: [],
      createdAt: '2026-07-26T00:00:00.000Z',
      updatedAt: '2026-07-26T00:00:00.000Z',
    }])
    vi.mocked(api.sources.listRuleSets).mockResolvedValue([{
      key: 'streaming',
      name: 'streaming',
      url: 'https://rules.example.com/streaming.yaml',
      format: 'mihomo',
      behavior: 'classical',
      updateInterval: 2,
      upstreamTarget: 'PROXY',
      referenced: true,
    }])
    vi.mocked(api.remoteRuleSets.create).mockImplementation(async payload => ({
      id: 'source-streaming',
      ...payload,
      createdAt: '2026-07-26T00:00:00.000Z',
      updatedAt: '2026-07-26T00:00:00.000Z',
    }))
    const user = userEvent.setup()
    render(<MemoryRouter><RemoteRuleSets /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'Add Supplemental Rule Set' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rule set source' }), 'source:source-1')

    expect(await screen.findByText('https://rules.example.com/streaming.yaml')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Copy rule set URL for streaming' }))
    expect(writeText).toHaveBeenCalledWith('https://rules.example.com/streaming.yaml')

    await user.click(screen.getByRole('button', { name: 'Fill' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.remoteRuleSets.create).toHaveBeenCalledWith(expect.objectContaining({
      name: 'streaming',
      url: 'https://rules.example.com/streaming.yaml',
      format: 'mihomo',
      behavior: 'classical',
      targetGroupId: 'builtin-proxy',
      updateInterval: 2,
    })))
    writeText.mockRestore()
  })

  it('keeps the editor open and explains a save failure', async () => {
    vi.mocked(api.remoteRuleSets.update).mockRejectedValue(
      new ApiError('Rule set URL is not publicly reachable', 400, 'invalid_url'),
    )
    const user = userEvent.setup()
    render(<MemoryRouter><RemoteRuleSets /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Rule set URL is not publicly reachable')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('collapses a large policy library and searches across hidden sections', async () => {
    groupStore.groups.splice(0, groupStore.groups.length,
      { id: 'builtin-proxy', name: 'PROXY', type: 'select', collectionIds: [], groupIds: [], builtins: [], enabled: true, order: 0, isBuiltin: true },
      { id: 'builtin-ai', name: 'AI', type: 'select', collectionIds: [], groupIds: [], builtins: [], enabled: true, order: 1, isBuiltin: true },
      { id: 'builtin-streaming', name: 'Streaming', type: 'select', collectionIds: [], groupIds: [], builtins: [], enabled: true, order: 2, isBuiltin: true },
      { id: 'builtin-social', name: 'Social', type: 'select', collectionIds: [], groupIds: [], builtins: [], enabled: true, order: 3, isBuiltin: true },
    )
    vi.mocked(api.remoteRuleSets.list).mockResolvedValue([
      makeRuleSet('proxy-domains', 'Proxy Domains', 'builtin-proxy'),
      makeRuleSet('ai-services', 'AI Services', 'builtin-ai'),
      makeRuleSet('netflix', 'Netflix', 'builtin-streaming'),
      makeRuleSet('social-media', 'Social Media', 'builtin-social'),
    ])
    const user = userEvent.setup()
    render(<MemoryRouter><RemoteRuleSets /></MemoryRouter>)

    expect(await screen.findByRole('button', { name: 'Toggle rule sets for PROXY' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Expand all' }))
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Toggle rule sets for / })
      .every(button => button.getAttribute('aria-expanded') === 'true')).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Collapse all' }))
    expect(screen.getByRole('button', { name: 'Expand all' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Toggle rule sets for PROXY' }))
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
    expect(screen.getByText('Proxy Domains')).toBeInTheDocument()

    await user.clear(screen.getByRole('textbox', { name: 'Find rule sets' }))
    await user.type(screen.getByRole('textbox', { name: 'Find rule sets' }), 'Netflix')
    expect(screen.getByText('Netflix')).toBeInTheDocument()
    expect(screen.queryByText('Proxy Domains')).not.toBeInTheDocument()
    expect(screen.getByText('1 matching rule sets across 1 policies')).toBeInTheDocument()
  })

  it('places active rule sets before inactive rule sets within a target', async () => {
    vi.mocked(api.remoteRuleSets.list).mockResolvedValue([
      { ...makeRuleSet('inactive-first', 'Inactive First', 'builtin-proxy'), enabled: false, sortOrder: 0 },
      { ...makeRuleSet('active-second', 'Active Second', 'builtin-proxy'), sortOrder: 999 },
    ])
    render(<MemoryRouter><RemoteRuleSets /></MemoryRouter>)

    const active = await screen.findByText('Active Second')
    const inactive = screen.getByText('Inactive First')
    expect(active.compareDocumentPosition(inactive) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('auto-expands the target policy section specified by ?group=', async () => {
    groupStore.groups.splice(0, groupStore.groups.length,
      { id: 'builtin-proxy', name: 'PROXY', type: 'select', collectionIds: [], groupIds: [], builtins: [], enabled: true, order: 0, isBuiltin: true },
      { id: 'builtin-ai', name: 'AI', type: 'select', collectionIds: [], groupIds: [], builtins: [], enabled: true, order: 1, isBuiltin: true },
      { id: 'builtin-streaming', name: 'Streaming', type: 'select', collectionIds: [], groupIds: [], builtins: [], enabled: true, order: 2, isBuiltin: true },
      { id: 'builtin-social', name: 'Social', type: 'select', collectionIds: [], groupIds: [], builtins: [], enabled: true, order: 3, isBuiltin: true },
    )
    vi.mocked(api.remoteRuleSets.list).mockResolvedValue([
      makeRuleSet('proxy-domains', 'Proxy Domains', 'builtin-proxy'),
      makeRuleSet('ai-services', 'AI Services', 'builtin-ai'),
      makeRuleSet('netflix', 'Netflix', 'builtin-streaming'),
      makeRuleSet('social-media', 'Social Media', 'builtin-social'),
    ])
    render(<MemoryRouter initialEntries={['/rules?tab=sets&group=builtin-ai']}><RemoteRuleSets /></MemoryRouter>)

    expect(await screen.findByRole('button', { name: 'Toggle rule sets for AI' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Toggle rule sets for PROXY' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('AI Services')).toBeInTheDocument()
  })
})

function makeRuleSet(
  id: string,
  name: string,
  targetGroupId: string,
  format: 'text' | 'mihomo' | 'singbox' | 'surge' = 'text',
) {
  return {
    id,
    name,
    url: `https://example.com/${id}.list`,
    format,
    behavior: 'domain' as const,
    sourceOverrides: {},
    targetGroupId,
    updateInterval: 24,
    enabled: true,
    sortOrder: 500,
    createdAt: '2026-07-14T00:00:00.000Z',
    updatedAt: '2026-07-14T00:00:00.000Z',
  }
}
