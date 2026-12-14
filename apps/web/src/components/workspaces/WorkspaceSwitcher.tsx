import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useState } from 'react'
import type { Workspace } from '@uni-conf/types'
import { useTranslation } from 'react-i18next'
import { api } from '@/lib/api'
import { DEFAULT_WORKSPACE_ID, getActiveWorkspaceId, setActiveWorkspaceId } from '@/lib/workspace'
import { Button } from '@/components/ui/Button/Button'
import { Input } from '@/components/ui/Input/Input'
import { Modal } from '@/components/ui/Modal/Modal'
import { SvgIcon } from '@/components/ui/Icons/Icons'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import { useHasUnsavedChanges } from '@/core/forms/use-unsaved-changes'
import styles from './WorkspaceSwitcher.module.css'

export function WorkspaceSwitcher() {
  const { t } = useTranslation()
  const confirm = useConfirmDialog()
  const hasUnsavedChanges = useHasUnsavedChanges()
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [activeId] = useState(getActiveWorkspaceId)
  const [managerOpen, setManagerOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [editingNames, setEditingNames] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const items = await api.workspaces.list()
    setLoadError(undefined)
    setWorkspaces(items)
    setEditingNames(Object.fromEntries(items.map(item => [item.id, item.name])))
    if (activeId !== DEFAULT_WORKSPACE_ID && !items.some(item => item.id === activeId)) {
      setActiveWorkspaceId(DEFAULT_WORKSPACE_ID)
      window.location.reload()
    }
  }, [activeId])

  useEffect(() => {
    // load updates state only after awaiting the workspace API.
    // oxlint-disable-next-line react/set-state-in-effect
    void load().catch(() => setLoadError(t('workspaces.load_failed')))
  }, [load, t])

  const confirmReloadIfDirty = useCallback(async (): Promise<boolean> => {
    if (!hasUnsavedChanges) return true
    return confirm({
      title: t('common.unsaved_changes_title'),
      description: t('common.unsaved_changes_confirm'),
      confirmLabel: t('common.discard_changes'),
      danger: true,
    })
  }, [confirm, hasUnsavedChanges, t])

  const switchWorkspace = async (id: string) => {
    if (id === activeId) return
    if (!(await confirmReloadIfDirty())) return
    setActiveWorkspaceId(id)
    window.location.reload()
  }

  const runAction = async (fallbackKey: string, task: () => Promise<boolean | void>) => {
    setBusy(true)
    setActionError(undefined)
    try {
      const reloads = await task()
      if (reloads) return
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t(fallbackKey))
    }
    setBusy(false)
  }

  const createWorkspace = () => {
    const name = newName.trim()
    if (!name) return
    void runAction('workspaces.create_failed', async () => {
      if (!(await confirmReloadIfDirty())) return
      const created = await api.workspaces.create(name)
      setActiveWorkspaceId(created.id)
      window.location.reload()
      return true
    })
  }

  const renameWorkspace = (workspace: Workspace) => {
    const name = editingNames[workspace.id]?.trim()
    if (!name || name === workspace.name) return
    void runAction('workspaces.rename_failed', async () => {
      await api.workspaces.update(workspace.id, name)
      await load()
    })
  }

  const confirmDeleteWorkspace = async (workspace: Workspace) => {
    await runAction('workspaces.delete_failed', async () => {
      await api.workspaces.remove(workspace.id)
      setPendingDeleteId(null)
      if (workspace.id === activeId) {
        setActiveWorkspaceId(DEFAULT_WORKSPACE_ID)
        window.location.reload()
        return true
      }
      await load()
    })
  }

  const modalError = actionError ?? loadError

  return (
    <>
      <div className={styles.switcher}>
        <div className={styles.controls}>
          <select
            id="workspace-switcher"
            className={styles.select}
            aria-label={t('workspaces.current')}
            value={activeId}
            onChange={event => void switchWorkspace(event.target.value)}
          >
            {workspaces.map(workspace => (
              <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
            ))}
          </select>
          <button
            type="button"
            className={styles.manageButton}
            onClick={() => { setActionError(undefined); setPendingDeleteId(null); setManagerOpen(true) }}
            aria-label={t('workspaces.manage')}
          >
            <SvgIcon name="moreHorizontal" size={16} />
          </button>
        </div>
        {loadError && (
          <div className={styles.sidebarError} role="alert">
            <span>{loadError}</span>
            <button
              type="button"
              className={styles.retryLink}
              onClick={() => void load().catch(() => setLoadError(t('workspaces.load_failed')))}
            >
              {t('common.refresh')}
            </button>
          </div>
        )}
      </div>

      <Modal
        open={managerOpen}
        onOpenChange={open => { setManagerOpen(open); if (!open) setPendingDeleteId(null) }}
        title={t('workspaces.manage')}
        description={t('workspaces.description')}
        size="md"
      >
        <div className={styles.createRow}>
          <Input
            value={newName}
            onChange={event => setNewName(event.target.value)}
            placeholder={t('workspaces.name_placeholder')}
            maxLength={60}
          />
          <Button onClick={createWorkspace} loading={busy} disabled={!newName.trim()}>
            {t('common.add')}
          </Button>
        </div>

        <div className={styles.list}>
          {workspaces.map(workspace => {
            const trimmedName = (editingNames[workspace.id] ?? workspace.name).trim()
            const confirmingDelete = pendingDeleteId === workspace.id
            const willDiscardUnsaved = workspace.id === activeId && hasUnsavedChanges
            return (
              <div className={styles.rowGroup} key={workspace.id}>
                <div className={styles.row}>
                  <Input
                    value={editingNames[workspace.id] ?? workspace.name}
                    onChange={event => setEditingNames(current => ({ ...current, [workspace.id]: event.target.value }))}
                    maxLength={60}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy || !trimmedName || trimmedName === workspace.name}
                    onClick={() => renameWorkspace(workspace)}
                  >
                    {t('common.save')}
                  </Button>
                  {!workspace.isDefault && (
                    <IconActionButton
                      action="delete"
                      disabled={busy}
                      onClick={() => {
                        setActionError(undefined)
                        setPendingDeleteId(current => (current === workspace.id ? null : workspace.id))
                      }}
                      aria-label={`${t('common.delete')}: ${workspace.name}`}
                    />
                  )}
                </div>
                {confirmingDelete && (
                  <div className={styles.deleteConfirmRow} role="alert">
                    <span className={styles.deleteConfirmText}>
                      {t('workspaces.delete_confirm', { name: workspace.name })}
                      {willDiscardUnsaved ? ` ${t('common.unsaved_changes_confirm')}` : ''}
                    </span>
                    <div className={styles.deleteConfirmActions}>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => setPendingDeleteId(null)}
                      >
                        {t('common.cancel')}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        loading={busy}
                        onClick={() => void confirmDeleteWorkspace(workspace)}
                      >
                        {t('common.delete')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {modalError && <div className={styles.error} role="alert">{modalError}</div>}
      </Modal>
    </>
  )
}
