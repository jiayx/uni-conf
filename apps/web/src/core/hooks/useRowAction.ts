import { useCallback, useState } from 'react'

export function useRowAction() {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)

  const run = useCallback(async (id: string, task: () => Promise<void>) => {
    setBusyId(id)
    setError(null)
    try {
      await task()
    } catch (err) {
      setError(err)
    } finally {
      setBusyId(current => (current === id ? null : current))
    }
  }, [])

  return { busyId, error, setError, run }
}
