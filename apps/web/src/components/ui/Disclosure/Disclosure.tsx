import { useState, type ReactNode } from 'react'
import { SvgIcon } from '@/components/ui/Icons/Icons'
import styles from './Disclosure.module.css'

export interface DisclosureProps {
  summary: ReactNode
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  panelClassName?: string
  children: ReactNode
}

export function Disclosure({
  summary,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  className = '',
  panelClassName = '',
  children,
}: DisclosureProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  const isOpen = controlledOpen ?? internalOpen

  const toggle = () => {
    const next = !isOpen
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }

  return (
    <div className={`${styles.disclosure} ${isOpen ? styles.open : ''} ${className}`}>
      <button type="button" className={styles.trigger} aria-expanded={isOpen} onClick={toggle}>
        <span className={styles.triggerLabel}>{summary}</span>
        <SvgIcon name="chevronRight" size={15} className={styles.chevron} />
      </button>
      {isOpen && <div className={`${styles.panel} ${panelClassName}`}>{children}</div>}
    </div>
  )
}
