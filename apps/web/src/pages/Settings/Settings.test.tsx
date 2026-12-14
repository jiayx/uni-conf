import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { Settings } from './Settings'
import { Toaster } from '@/components/ui/Toast/Toaster'
import { ApiError, api } from '@/lib/api'
import { clearStoredApiKey, setStoredApiKey } from '@/lib/auth'
import i18n from '@/i18n'
import type { AppSettings } from '@uni-conf/types'
import { MAX_BACKUP_JSON_BYTES } from '@uni-conf/shared'

const settings = vi.hoisted((): AppSettings => ({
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
}))
const actions = vi.hoisted(() => ({
  applySettings: vi.fn(),
  resetAllStores: vi.fn(),
}))

vi.mock('@/store', () => ({
  useSettingsStore: () => ({ ...settings, applySettings: actions.applySettings }),
  resetAllStores: actions.resetAllStores,
}))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    api: {
      ...actual.api,
      settings: {
        get: vi.fn(), update: vi.fn(), exportData: vi.fn(), validateImportData: vi.fn(),
        importData: vi.fn(), clearData: vi.fn(),
      },
    },
  }
})

describe('Settings data safety', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.settings.update).mockReset()
    clearStoredApiKey()
    void i18n.changeLanguage('en')
    vi.mocked(api.settings.get).mockResolvedValue(settings)
    vi.stubGlobal('confirm', vi.fn(() => true))
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  })

  it('validates an uploaded backup before destructive restore and resets stores', async () => {
    vi.mocked(api.settings.validateImportData).mockResolvedValue({
      version: 7, totalRows: 4, tables: { sources: 1, nodes: 3 }, containsSensitiveData: true,
    })
    vi.mocked(api.settings.importData).mockResolvedValue(undefined)
    const user = userEvent.setup()
    const { container } = render(<MemoryRouter><Settings /><Toaster /></MemoryRouter>)
    await waitForImportReady()
    const input = container.querySelector('input[type="file"]') as HTMLInputElement

    await user.upload(input, new File([JSON.stringify({ version: 7, tables: {} })], 'backup.json', { type: 'application/json' }))

    expect(api.settings.validateImportData).toHaveBeenCalledOnce()
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('4 rows'))
    expect(api.settings.importData).toHaveBeenCalledOnce()
    expect(actions.resetAllStores).toHaveBeenCalledOnce()
    expect(await screen.findByText('Data imported successfully')).toBeInTheDocument()
    expect(api.settings.get).toHaveBeenCalledTimes(2)
    expect(actions.applySettings).toHaveBeenLastCalledWith(settings)
  })

  it('warns that plaintext exports contain credentials', async () => {
    vi.mocked(api.settings.exportData).mockResolvedValue(new Blob(['{}'], { type: 'application/json' }))
    const createObjectURL = vi.fn(() => 'blob:backup')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
    const user = userEvent.setup()
    render(<MemoryRouter><Settings /><Toaster /></MemoryRouter>)
    await waitForImportReady()

    await user.click(screen.getByRole('button', { name: 'Export All Data' }))

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('node passwords'))
    expect(api.settings.exportData).toHaveBeenCalledOnce()
  })

  it('rejects oversized backups before reading or validating them', async () => {
    const text = vi.fn()
    const oversizedFile = { name: 'huge.json', size: MAX_BACKUP_JSON_BYTES + 1, text } as unknown as File
    const { container } = render(<MemoryRouter><Settings /><Toaster /></MemoryRouter>)
    await waitForImportReady()
    const input = container.querySelector('input[type="file"]') as HTMLInputElement

    fireEvent.change(input, { target: { files: [oversizedFile] } })

    expect(await screen.findByText('Backup file must not exceed 48 MiB.')).toBeInTheDocument()
    expect(text).not.toHaveBeenCalled()
    expect(api.settings.validateImportData).not.toHaveBeenCalled()
  })

  it('keeps restore failures diagnosable and does not reload settings after a rejected import', async () => {
    vi.mocked(api.settings.validateImportData).mockResolvedValue({
      version: 7, totalRows: 1, tables: { sources: 1 }, containsSensitiveData: true,
    })
    vi.mocked(api.settings.importData).mockRejectedValueOnce(
      new ApiError('Backup restore failed', 409, 'backup_conflict', 'request-backup-1'),
    )
    const user = userEvent.setup()
    const { container } = render(<MemoryRouter><Settings /><Toaster /></MemoryRouter>)
    await waitForImportReady()
    const input = container.querySelector('input[type="file"]') as HTMLInputElement

    await user.upload(input, new File([JSON.stringify({ version: 7, tables: {} })], 'backup.json', { type: 'application/json' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Backup restore failed')
    expect(screen.getByText('backup_conflict · request-backup-1')).toBeInTheDocument()
    expect(api.settings.get).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Import Data' })).toBeEnabled()
  })

  it('reloads authoritative settings and resets stores after clearing all data', async () => {
    const resetSettings = { ...settings, language: 'en' as const, theme: 'system' as const }
    vi.mocked(api.settings.get).mockResolvedValueOnce(settings).mockResolvedValueOnce(resetSettings)
    vi.mocked(api.settings.clearData).mockResolvedValue()
    const user = userEvent.setup()
    render(<MemoryRouter><Settings /><Toaster /></MemoryRouter>)
    await waitForImportReady()

    await user.click(screen.getByRole('button', { name: 'Clear All Data' }))

    expect(api.settings.clearData).toHaveBeenCalledOnce()
    expect(actions.resetAllStores).toHaveBeenCalledOnce()
    expect(await screen.findByText('Data cleared')).toBeInTheDocument()
    expect(api.settings.get).toHaveBeenCalledTimes(2)
    expect(actions.applySettings).toHaveBeenLastCalledWith(resetSettings)
  })

  it('shows the active export node naming description inline', async () => {
    render(<MemoryRouter><Settings /></MemoryRouter>)
    expect(await screen.findByText(/Name by region and sequence/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Standardized Naming' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep Original' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Region + Sequence' })).not.toBeInTheDocument()
  })

  it('edits the DNS policy globally via explicit Save and explains its scope', async () => {
    vi.mocked(api.settings.update)
      .mockResolvedValueOnce({ ...settings, dnsRealIpDomains: ['*.example.com'] })
    const user = userEvent.setup()
    render(<MemoryRouter><Settings /><Toaster /></MemoryRouter>)

    expect(await screen.findByText(/QuixoticHeart's managed FakeIP exceptions are always merged/)).toBeInTheDocument()
    const domains = screen.getByRole('textbox', { name: 'Additional real-IP domains' })
    await user.type(domains, '*.example.com')
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0]!)
    expect(api.settings.update).toHaveBeenLastCalledWith({ dnsRealIpDomains: ['*.example.com'] })
  })

  it('rejects malformed real-IP domain patterns before saving', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Settings /></MemoryRouter>)
    const domains = await screen.findByRole('textbox', { name: 'Additional real-IP domains' })

    await user.type(domains, 'example.com"; injected: true')
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0]!)

    expect(screen.getByText('Enter valid domains or wildcard domains, up to 256 entries.')).toBeInTheDocument()
    expect(api.settings.update).not.toHaveBeenCalled()
  })

  it('keeps the authoritative selection and shows diagnostics when a setting update fails', async () => {
    vi.mocked(api.settings.update).mockRejectedValueOnce(
      new ApiError('Settings update failed', 409, 'settings_conflict', 'request-settings-1'),
    )
    const user = userEvent.setup()
    render(<MemoryRouter><Settings /><Toaster /></MemoryRouter>)

    const darkButton = await screen.findByRole('button', { name: 'Dark' })
    await waitFor(() => expect(darkButton).toBeEnabled())
    await user.click(darkButton)

    expect(await screen.findByRole('alert')).toHaveTextContent('Settings update failed')
    expect(screen.getByText('settings_conflict · request-settings-1')).toBeInTheDocument()
    expect(darkButton).toHaveAttribute('aria-pressed', 'false')
    expect(darkButton).toBeEnabled()
  })

  it('serializes global setting mutations while one save is pending', async () => {
    let resolveUpdate: ((value: AppSettings) => void) | undefined
    vi.mocked(api.settings.update)
      .mockImplementationOnce(() => new Promise(resolve => {
        resolveUpdate = resolve
      }))
      .mockResolvedValueOnce({ ...settings, theme: 'dark' })
    const user = userEvent.setup()
    render(<MemoryRouter><Settings /></MemoryRouter>)

    const originalButton = await screen.findByRole('button', { name: 'Keep Original' })
    await waitFor(() => expect(originalButton).toBeEnabled())
    await user.click(originalButton)
    expect(api.settings.update).toHaveBeenCalledTimes(1)
    const darkButton = screen.getByRole('button', { name: 'Dark' })
    expect(darkButton).toBeEnabled()
    await user.click(darkButton)
    expect(api.settings.update).toHaveBeenCalledTimes(1)

    resolveUpdate?.({ ...settings, exportNodeNamingMode: 'original' })
    await waitFor(() => expect(api.settings.update).toHaveBeenCalledTimes(2))
    expect(api.settings.update).toHaveBeenLastCalledWith({ theme: 'dark' })
  })

  it('renders a loading skeleton until the initial authoritative settings request settles', async () => {
    let resolveSettings: ((value: AppSettings) => void) | undefined
    vi.mocked(api.settings.get).mockReset().mockImplementationOnce(() => new Promise(resolve => {
      resolveSettings = resolve
    }))
    const { container } = render(<MemoryRouter><Settings /></MemoryRouter>)

    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dark' })).not.toBeInTheDocument()
    await waitFor(() => expect(api.settings.get).toHaveBeenCalledOnce())

    resolveSettings?.(settings)
    const darkButton = await screen.findByRole('button', { name: 'Dark' })
    expect(darkButton).toBeEnabled()
  })

  it('allows free typing and restores the authoritative refresh interval when persistence fails', async () => {
    vi.mocked(api.settings.update).mockRejectedValueOnce(
      new ApiError('Interval update failed', 503, 'settings_unavailable', 'request-settings-2'),
    )
    const user = userEvent.setup()
    render(<MemoryRouter><Settings /><Toaster /></MemoryRouter>)
    const interval = await screen.findByRole('spinbutton', { name: 'Default subscription refresh interval (minutes)' })
    await waitFor(() => expect(interval).toBeEnabled())

    await user.clear(interval)
    await user.type(interval, '30')
    await user.click(screen.getAllByRole('button', { name: 'Save' })[1]!)

    expect(await screen.findByRole('alert')).toHaveTextContent('Interval update failed')
    expect(interval).toHaveValue(240)
    expect(screen.getByText('settings_unavailable · request-settings-2')).toBeInTheDocument()
  })

  it('hides Forget Access Key when no key is stored and shows it when stored', async () => {
    const { unmount } = render(<MemoryRouter><Settings /></MemoryRouter>)
    await waitForImportReady()
    expect(screen.queryByRole('button', { name: 'Forget Access Key' })).not.toBeInTheDocument()
    unmount()

    setStoredApiKey('secret-key')
    render(<MemoryRouter><Settings /></MemoryRouter>)
    await waitForImportReady()
    expect(screen.getByRole('button', { name: 'Forget Access Key' })).toBeInTheDocument()
  })

  it('exposes automatic refresh toggle and interval input', async () => {
    render(<MemoryRouter><Settings /></MemoryRouter>)

    expect(await screen.findByRole('switch', { name: 'Auto refresh subscriptions' })).toBeChecked()
    expect(screen.getByRole('spinbutton', { name: 'Default subscription refresh interval (minutes)' })).toBeInTheDocument()
  })
})

async function waitForImportReady(): Promise<void> {
  await waitFor(
    () => expect(screen.getByRole('button', { name: 'Import Data' })).toBeEnabled(),
    { timeout: 5000 },
  )
}
