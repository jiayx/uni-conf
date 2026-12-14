import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { Export } from './Export'
import { api } from '@/lib/api'
import i18n from '@/i18n'
import type { ExportConfig, ExportResult } from '@uni-conf/types'

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    api: {
      ...actual.api,
      export: {
        ...actual.api.export,
        listConfigs: vi.fn(),
        downloadFormat: vi.fn(),
        previewFormat: vi.fn(),
        resetToken: vi.fn(),
        createConfig: vi.fn(),
        updateConfig: vi.fn(),
        deleteConfig: vi.fn(),
      },
    },
  }
})

const configs: ExportConfig[] = [{
  id: 'default-mihomo',
  name: 'UniConf',
  format: 'mihomo',
  token: 'default-token',
  enabled: true,
  createdAt: '2026-07-14T00:00:00.000Z',
  updatedAt: '2026-07-14T00:00:00.000Z',
}, {
  id: 'advanced-1',
  name: 'Mobile',
  format: 'singbox',
  token: 'mobile-token',
  enabled: true,
  createdAt: '2026-07-14T00:00:00.000Z',
  updatedAt: '2026-07-14T00:00:00.000Z',
}]

const preview: ExportResult = {
  format: 'mihomo',
  capabilityProfile: { id: 'uni-conf-exporter', revision: 1, format: 'mihomo' },
  content: 'proxies: []\n',
  contentType: 'text/yaml; charset=utf-8',
  warnings: [],
  readiness: { ready: true, blockingWarnings: [] },
}

describe('Export', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
    vi.mocked(api.export.listConfigs).mockResolvedValue(configs)
    vi.mocked(api.export.previewFormat).mockResolvedValue(preview)
    vi.mocked(api.export.downloadFormat).mockResolvedValue({
      blob: new Blob(['proxies: []\n'], { type: 'text/yaml' }),
      filename: 'mihomo.yaml',
    })
  })

  it('copies a public URL directly without generating the export first', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    render(<MemoryRouter><Export /></MemoryRouter>)

    await user.click(await screen.findByText('Choose a client / More formats'))
    await user.click((await screen.findAllByRole('button', { name: 'Copy URL' }))[0]!)

    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(
      '/sub/default-token/mihomo.yaml?name=UniConf%20%C2%B7%20Mihomo',
    ))
    expect(api.export.previewFormat).not.toHaveBeenCalled()
    writeText.mockRestore()
  })

  it('copies universal full-config and nodes-only links', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    render(<MemoryRouter><Export /></MemoryRouter>)
    await user.click(await screen.findByRole('button', { name: 'Copy Universal link · Full configuration' }))
    expect(writeText).toHaveBeenLastCalledWith('http://localhost:3000/sub/default-token')
    await user.click(screen.getByRole('button', { name: 'Copy Universal link · Nodes only' }))
    expect(writeText).toHaveBeenLastCalledWith('http://localhost:3000/sub/default-token?mode=nodes')
    writeText.mockRestore()
  })

  it('offers client-specific deep links after expanding more formats', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Export /></MemoryRouter>)
    const trigger = await screen.findByRole('button', { name: 'Choose a client / More formats' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    const loonLink = await screen.findByRole('link', { name: 'Import into Loon' })
    expect(loonLink).toHaveAttribute(
      'href',
      expect.stringMatching(/^loon:\/\/import\?sub=http%3A%2F%2Flocalhost%3A3000%2Fsub%2Fdefault-token%2Floon\.conf/),
    )

    const singBoxLinks = screen.getAllByRole('link', { name: 'Import into sing-box' })
    expect(singBoxLinks).toHaveLength(2)
    expect(singBoxLinks.at(-1)).toHaveAttribute(
      'href',
      expect.stringMatching(/^sing-box:\/\/import-remote-profile\?url=.*mobile-token.*#Mobile$/),
    )

    expect(screen.queryByRole('link', { name: 'Import into Quantumult X' })).not.toBeInTheDocument()
  })

  it('recognizes the default export profile in a custom workspace', async () => {
    vi.mocked(api.export.listConfigs).mockResolvedValueOnce([{
      ...configs[0]!,
      id: 'workspace-id:default-mihomo',
      workspaceId: 'workspace-id',
    }])
    const user = userEvent.setup()
    render(<MemoryRouter><Export /></MemoryRouter>)

    expect(await screen.findByText('Default Export')).toBeInTheDocument()
    expect(screen.getByText('Quick Export Links')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Choose a client / More formats' }))
    expect(screen.getByRole('link', { name: 'Import into Loon' })).toBeInTheDocument()
    expect(screen.queryByText('Advanced Export Profiles')).not.toBeInTheDocument()
  })

  it('previews a profile and allows downloading directly from the preview modal', async () => {
    const createObjectURL = vi.fn(() => 'blob:export')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const user = userEvent.setup()
    render(<MemoryRouter><Export /></MemoryRouter>)

    expect(await screen.findByText('Mobile')).toBeInTheDocument()
    const previews = screen.getAllByRole('button', { name: 'Preview Config' })
    await user.click(previews.at(-1)!)

    expect(api.export.previewFormat).toHaveBeenCalledWith('singbox', 'advanced-1')
    const dialog = await screen.findByRole('dialog', { name: /Mobile/ })
    await user.click(within(dialog).getByRole('button', { name: 'Download Config' }))
    expect(api.export.downloadFormat).toHaveBeenCalledWith('singbox', 'advanced-1')
  })

  it('shows every compatibility notice in the export preview', async () => {
    vi.mocked(api.export.previewFormat).mockResolvedValueOnce({
      ...preview,
      warnings: Array.from({ length: 4 }, (_, index) => ({
        client: 'mihomo',
        level: 'unsupported',
        message: `提示 ${index + 1}`,
        messageEn: `Notice ${index + 1}`,
      })),
    })
    const user = userEvent.setup()
    render(<MemoryRouter><Export /></MemoryRouter>)

    await user.click((await screen.findAllByRole('button', { name: 'Preview Config' }))[0]!)
    await user.click(await screen.findByText('Export notices (4)'))

    for (let index = 1; index <= 4; index += 1) {
      expect(await screen.findByText(`Notice ${index}`)).toBeInTheDocument()
    }
  })

  it('reveals and hides a subscription URL without a confirmation step', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Export /></MemoryRouter>)

    expect(screen.queryByText(/mobile-token/)).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Show Link' }))
    expect(screen.getByText(/mobile-token/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Hide link' }))
    expect(screen.queryByText(/mobile-token/)).not.toBeInTheDocument()
  })

  it('shows a scannable QR code for each subscription URL', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Export /></MemoryRouter>)

    await user.click((await screen.findAllByRole('button', { name: 'Scan to Add' })).at(-1)!)

    expect(screen.getByRole('dialog', { name: 'Mobile Subscription QR Code' })).toBeInTheDocument()
    expect(screen.getByTitle('Subscription URL QR code')).toBeInTheDocument()
  })

  it('names the affected export profile in subscription and token confirmations', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<MemoryRouter><Export /></MemoryRouter>)

    await user.click((await screen.findAllByRole('switch', { name: 'Mobile' })).at(-1)!)
    expect(confirm).toHaveBeenLastCalledWith(expect.stringMatching(/Mobile.*all public links/s))

    await user.click(screen.getByRole('button', { name: 'More: Mobile' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Reset Token' }))
    expect(confirm).toHaveBeenLastCalledWith(expect.stringMatching(/Mobile.*all existing public links/is))
  })

  it('updates a changed profile without reloading the list', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.mocked(api.export.updateConfig).mockResolvedValue({ ...configs[1]!, enabled: false })
    const user = userEvent.setup()
    render(<MemoryRouter><Export /></MemoryRouter>)

    await user.click((await screen.findAllByRole('switch', { name: 'Mobile' })).at(-1)!)

    await waitFor(() => expect(api.export.updateConfig).toHaveBeenCalledWith(
      'advanced-1',
      { enabled: false },
    ))
    expect(api.export.listConfigs).toHaveBeenCalledTimes(1)
  })

  it('shows guidance that changes with the selected export format', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Export /></MemoryRouter>)

    await user.click(await screen.findByRole('button', { name: 'New Advanced Export Profile' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/Exportable node protocols:/)).toHaveTextContent(/global FakeIP policy/)

    await user.selectOptions(within(dialog).getByLabelText('Export Format'), 'nodes_base64')
    expect(within(dialog).getByText(/Exports nodes only/)).toHaveTextContent(/without DNS, policy groups, or routing rules/)
  })
})
