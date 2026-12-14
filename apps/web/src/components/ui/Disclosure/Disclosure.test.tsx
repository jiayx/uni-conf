import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Disclosure } from './Disclosure'

describe('Disclosure', () => {
  it('starts collapsed by default and toggles panel visibility with aria-expanded', async () => {
    const user = userEvent.setup()
    render(
      <Disclosure summary="Advanced options">
        <p>Hidden details</p>
      </Disclosure>,
    )

    const trigger = screen.getByRole('button', { name: 'Advanced options' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Hidden details')).not.toBeInTheDocument()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Hidden details')).toBeInTheDocument()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Hidden details')).not.toBeInTheDocument()
  })

  it('supports defaultOpen and controlled open state', async () => {
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    const { rerender } = render(
      <Disclosure summary="Export warnings" defaultOpen>
        <p>Warning item</p>
      </Disclosure>,
    )

    expect(screen.getByText('Warning item')).toBeInTheDocument()

    rerender(
      <Disclosure summary="Controlled" open={false} onOpenChange={onOpenChange}>
        <p>Controlled body</p>
      </Disclosure>,
    )

    await user.click(screen.getByRole('button', { name: 'Controlled' }))
    expect(onOpenChange).toHaveBeenCalledWith(true)
    expect(screen.queryByText('Controlled body')).not.toBeInTheDocument()
  })
})
