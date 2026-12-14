import { beforeEach, describe, expect, it } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import i18n from '@/i18n'
import { ApiError } from '@/lib/api'
import { toast, useToastStore } from '@/store/toast.store'
import { Toaster } from './Toaster'

describe('Toaster', () => {
  beforeEach(async () => {
    toast.clear()
    await i18n.changeLanguage('en')
  })

  it('renders success and warning toasts and dismisses them on close', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><Toaster /></MemoryRouter>)

    act(() => {
      toast.success('Saved changes')
      toast.warning('Partial refresh')
    })

    expect(screen.getByText('Saved changes')).toBeInTheDocument()
    expect(screen.getByText('Partial refresh')).toBeInTheDocument()
    expect(screen.getAllByRole('status')).toHaveLength(2)

    await user.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    expect(screen.queryByText('Saved changes')).not.toBeInTheDocument()
    expect(screen.getByText('Partial refresh')).toBeInTheDocument()
  })

  it('renders ApiError diagnostics and dependency remediation links in alert toasts', () => {
    render(<MemoryRouter><Toaster /></MemoryRouter>)

    const error = new ApiError(
      'Group is in use',
      409,
      'resource_in_use',
      'req-toast-1',
      {
        dependencies: [{
          type: 'rule',
          id: 'rule-9',
          name: 'Custom Rule',
          remediation: { target: 'rules', id: 'rule-9' },
        }],
      },
    )

    act(() => {
      toast.error(error)
    })

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Group is in use')
    expect(alert).toHaveTextContent('resource_in_use · req-toast-1')
    expect(screen.getByRole('link', { name: /Custom Rule/ })).toHaveAttribute('href', '/rules?edit=rule-9')
  })

  it('caps the toast queue at 4 items', () => {
    act(() => {
      for (let i = 1; i <= 6; i += 1) {
        toast.success(`Toast ${i}`)
      }
    })

    expect(useToastStore.getState().items.map(item => item.message)).toEqual([
      'Toast 3',
      'Toast 4',
      'Toast 5',
      'Toast 6',
    ])
  })
})
