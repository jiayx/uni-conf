import { useCallback, useState } from 'react'

export function toggleSetItem<T>(current: ReadonlySet<T>, item: T): Set<T> {
  const next = new Set(current)
  if (next.has(item)) next.delete(item)
  else next.add(item)
  return next
}

export function useSetToggle<T>(initial?: Iterable<T>) {
  const [set, setSet] = useState<Set<T>>(() => new Set(initial))
  const toggle = useCallback((item: T) => {
    setSet(current => toggleSetItem(current, item))
  }, [])
  return [set, toggle, setSet] as const
}
