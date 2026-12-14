import { useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useTranslation } from 'react-i18next'
import { Button } from '../Button/Button'
import styles from './Modal.module.css'

interface ModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg'
  closeDisabled?: boolean
  dirty?: boolean
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void
}

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
  closeDisabled = false,
  dirty = false,
  onSubmit,
}: ModalProps) {
  const { t } = useTranslation()
  const hasBody = children != null
  const contentRef = useRef<HTMLDivElement>(null)
  const [discardRequested, setDiscardRequested] = useState(false)

  if (discardRequested && (!open || !dirty)) {
    setDiscardRequested(false)
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && closeDisabled) return
    if (!nextOpen && dirty) {
      setDiscardRequested(true)
      return
    }
    onOpenChange(nextOpen)
  }

  const discardAndClose = () => {
    setDiscardRequested(false)
    onOpenChange(false)
  }

  const bodyAndFooter = (
    <>
      {hasBody && <div className={styles.body}>{children}</div>}
      {(footer || discardRequested) && (
        <div className={styles.footer}>
          {discardRequested ? (
            <div className={styles.discardPrompt} role="alert">
              <div className={styles.discardMessage}>
                <strong>{t('common.unsaved_changes_title')}</strong>
                <span>{t('common.unsaved_changes_close_confirm')}</span>
              </div>
              <div className={styles.discardActions}>
                <Button variant="secondary" autoFocus onClick={() => setDiscardRequested(false)}>
                  {t('common.continue_editing')}
                </Button>
                <Button variant="danger" onClick={discardAndClose}>
                  {t('common.discard_changes')}
                </Button>
              </div>
            </div>
          ) : footer}
        </div>
      )}
    </>
  )

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          ref={contentRef}
          className={`${styles.content} ${styles[size]} ${hasBody ? '' : styles.noBody}`}
          tabIndex={-1}
          onOpenAutoFocus={event => {
            const container = contentRef.current
            const active = document.activeElement
            if (container && active instanceof HTMLElement && container.contains(active) && active !== container) {
              event.preventDefault()
              return
            }
            const autoFocused = container?.querySelector<HTMLElement>('[autofocus]')
            if (autoFocused) {
              event.preventDefault()
              autoFocused.focus()
              return
            }
            event.preventDefault()
            container?.focus()
          }}
        >
          <div className={styles.header}>
            <div>
              <Dialog.Title className={styles.title}>{title}</Dialog.Title>
              {description && <Dialog.Description className={styles.description}>{description}</Dialog.Description>}
            </div>
            <Dialog.Close asChild>
              <button type="button" className={styles.closeButton} aria-label={t('common.close')} disabled={closeDisabled}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </Dialog.Close>
          </div>
          {onSubmit ? (
            <form className={styles.form} onSubmit={onSubmit} noValidate>
              {bodyAndFooter}
            </form>
          ) : bodyAndFooter}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function ModalClose({ children }: { children: ReactElement }) {
  return <Dialog.Close asChild>{children}</Dialog.Close>
}

interface FormModalProps extends Omit<ModalProps, 'footer' | 'onOpenChange' | 'onSubmit'> {
  onClose: () => void
  onSave: () => void | Promise<void>
  saving?: boolean
  saveLabel?: string
  saveDisabled?: boolean
  cancelLabel?: string
  footerExtra?: ReactNode
}

export function FormModal({
  onClose,
  onSave,
  saving = false,
  saveLabel,
  saveDisabled = false,
  cancelLabel,
  closeDisabled,
  footerExtra,
  ...props
}: FormModalProps) {
  const { t } = useTranslation()
  const lockClose = closeDisabled ?? saving
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving || saveDisabled) return
    void onSave()
  }

  return (
    <Modal
      {...props}
      closeDisabled={lockClose}
      onOpenChange={open => { if (!open) onClose() }}
      onSubmit={handleSubmit}
      footer={
        <>
          {footerExtra}
          <ModalClose>
            <Button type="button" variant="secondary" disabled={lockClose}>
              {cancelLabel ?? t('common.cancel')}
            </Button>
          </ModalClose>
          <Button type="submit" loading={saving} disabled={saveDisabled}>
            {saveLabel ?? t('common.save')}
          </Button>
        </>
      }
    />
  )
}
