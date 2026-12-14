import { useCallback, useState } from 'react'
import { toast } from '@/store/toast.store'

export function useRowAction() {
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState<unknown>(null)

  const isBusy = useCallback((id: string) => busyIds.has(id), [busyIds])

  const run = useCallback(async (id: string, task: () => Promise<void>) => {
    setBusyIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
    setError(null)
    try {
      await task()
    } catch (err) {
      setError(err)
      toast.error(err)
    } finally {
      setBusyIds((prev) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }, [])

  return { busyIds, isBusy, error, setError, run }
}
