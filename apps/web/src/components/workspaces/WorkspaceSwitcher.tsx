import { IconActionButton } from '@/components/ui/IconActionButton/IconActionButton'
import { useCallback, useEffect, useState } from 'react'
import type { Workspace } from '@uni-conf/types'
import { useTranslation } from 'react-i18next'
import { api } from '@/lib/api'
import { DEFAULT_WORKSPACE_ID, getActiveWorkspaceId, setActiveWorkspaceId } from '@/lib/workspace'
import { Button } from '@/components/ui/Button/Button'
import { Input } from '@/components/ui/Input/Input'
import { Modal } from '@/components/ui/Modal/Modal'
import { useConfirmDialog } from '@/components/ui/ConfirmDialog/useConfirmDialog'
import styles from './WorkspaceSwitcher.module.css'

export function WorkspaceSwitcher() {
  const { t } = useTranslation()
  const confirm = useConfirmDialog()
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [activeId] = useState(getActiveWorkspaceId)
  const [managerOpen, setManagerOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [editingNames, setEditingNames] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const load = useCallback(async () => {
    const items = await api.workspaces.list()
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
    void load().catch(() => setError(t('workspaces.load_failed')))
  }, [load, t])

  const switchWorkspace = (id: string) => {
    if (id === activeId) return
    setActiveWorkspaceId(id)
    window.location.reload()
  }

  const runAction = async (fallbackKey: string, task: () => Promise<boolean | void>) => {
    setBusy(true)
    setError(undefined)
    try {
      const reloads = await task()
      if (reloads) return
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t(fallbackKey))
    }
    setBusy(false)
  }

  const createWorkspace = () => {
    const name = newName.trim()
    if (!name) return
    void runAction('workspaces.create_failed', async () => {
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

  const deleteWorkspace = async (workspace: Workspace) => {
    const accepted = await confirm({
      title: t('workspaces.delete_title'),
      description: t('workspaces.delete_confirm', { name: workspace.name }),
      confirmLabel: t('common.delete'),
      danger: true,
    })
    if (!accepted) return
    await runAction('workspaces.delete_failed', async () => {
      await api.workspaces.remove(workspace.id)
      if (workspace.id === activeId) {
        setActiveWorkspaceId(DEFAULT_WORKSPACE_ID)
        window.location.reload()
        return true
      }
      await load()
    })
  }

  return (
    <>
      <div className={styles.switcher}>
        <div className={styles.controls}>
          <select
            id="workspace-switcher"
            className={styles.select}
            aria-label={t('workspaces.current')}
            value={activeId}
            onChange={event => switchWorkspace(event.target.value)}
          >
            {workspaces.map(workspace => (
              <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
            ))}
          </select>
          <button
            type="button"
            className={styles.manageButton}
            onClick={() => setManagerOpen(true)}
            aria-label={t('workspaces.manage')}
          >
            <span aria-hidden="true">•••</span>
          </button>
        </div>
      </div>

      <Modal
        open={managerOpen}
        onOpenChange={setManagerOpen}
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
          {workspaces.map(workspace => (
            <div className={styles.row} key={workspace.id}>
              <Input
                value={editingNames[workspace.id] ?? workspace.name}
                onChange={event => setEditingNames(current => ({ ...current, [workspace.id]: event.target.value }))}
                maxLength={60}
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={busy || editingNames[workspace.id]?.trim() === workspace.name}
                onClick={() => renameWorkspace(workspace)}
              >
                {t('common.save')}
              </Button>
              {!workspace.isDefault && (
                <IconActionButton
                  action="delete"
                  disabled={busy}
                  onClick={() => void deleteWorkspace(workspace)}
                  aria-label={`${t('common.delete')}: ${workspace.name}`}
                />
              )}
            </div>
          ))}
        </div>
        {error && <div className={styles.error} role="alert">{error}</div>}
      </Modal>
    </>
  )
}
