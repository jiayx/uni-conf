import { useCallback, useMemo, useState } from 'react'
import { toast } from '@/store/toast.store'

export function useBatchSelection(
  visibleIds: readonly string[],
  maxSelection: number,
  applyEnabled: (ids: string[], enabled: boolean) => Promise<void>,
) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)

  const selectableVisibleIds = useMemo(
    () => visibleIds.slice(0, maxSelection),
    [visibleIds, maxSelection],
  )
  const allVisibleSelected =
    selectableVisibleIds.length > 0 && selectableVisibleIds.every(id => selectedIds.has(id))

  const toggleOne = useCallback((id: string) => {
    setSelectedIds(current => {
      const next = new Set(current)
      if (next.has(id)) {
        next.delete(id)
      } else if (next.size < maxSelection) {
        next.add(id)
      }
      return next
    })
  }, [maxSelection])

  const toggleAllVisible = useCallback(() => {
    setSelectedIds(current => {
      const next = new Set(current)
      if (allVisibleSelected) {
        for (const id of selectableVisibleIds) next.delete(id)
      } else {
        for (const id of selectableVisibleIds) {
          if (next.size >= maxSelection) break
          next.add(id)
        }
      }
      return next
    })
  }, [allVisibleSelected, maxSelection, selectableVisibleIds])

  const clear = useCallback(() => setSelectedIds(new Set()), [])

  const removeId = useCallback((id: string) => {
    setSelectedIds(current => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }, [])

  const setEnabled = useCallback(async (enabled: boolean) => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setBusy(true)
    setError(null)
    try {
      await applyEnabled(ids, enabled)
      setSelectedIds(new Set())
    } catch (err) {
      setError(err)
      toast.error(err)
    } finally {
      setBusy(false)
    }
  }, [applyEnabled, selectedIds])

  return {
    selectedIds,
    setSelectedIds,
    allVisibleSelected,
    busy,
    error,
    setError,
    toggleOne,
    toggleAllVisible,
    clear,
    removeId,
    setEnabled,
  }
}
