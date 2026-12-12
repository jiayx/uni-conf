import { useCallback, useState } from 'react'
import { formValuesEqual, useUnsavedChangesGuard } from '@/core/forms/use-unsaved-changes'

export function useFormModal<TForm, TItem = null>(createInitial: () => TForm, initialOpen = false) {
  const [open, setOpen] = useState(initialOpen)
  const [editing, setEditing] = useState<TItem | null>(null)
  const [form, setForm] = useState<TForm>(createInitial)
  const [initialForm, setInitialForm] = useState<TForm>(createInitial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)

  const dirty = open && !formValuesEqual(form, initialForm)
  useUnsavedChangesGuard(dirty)

  const openCreate = useCallback((initial?: TForm) => {
    const next = initial ?? createInitial()
    setEditing(null)
    setForm(next)
    setInitialForm(next)
    setError(null)
    setOpen(true)
  }, [createInitial])

  const openEdit = useCallback((item: TItem, initial: TForm) => {
    setEditing(item)
    setForm(initial)
    setInitialForm(initial)
    setError(null)
    setOpen(true)
  }, [])

  const close = useCallback(() => {
    if (saving) return
    setOpen(false)
    setEditing(null)
    setError(null)
  }, [saving])

  const setField = useCallback(<K extends keyof TForm>(key: K, value: TForm[K]) => {
    setForm(current => ({ ...current, [key]: value }))
  }, [])

  return {
    open,
    setOpen,
    editing,
    setEditing,
    form,
    setForm,
    initialForm,
    setInitialForm,
    dirty,
    saving,
    setSaving,
    error,
    setError,
    openCreate,
    openEdit,
    close,
    setField,
  }
}
