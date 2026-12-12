import type { BatchEnabledResult } from '@/lib/api'

export const sortByOrder = <T extends { order: number }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => a.order - b.order)

export const replaceById = <T extends { id: string }>(items: readonly T[], id: string, updated: T): T[] =>
  items.map(item => (item.id === id ? updated : item))

export const removeById = <T extends { id: string }>(items: readonly T[], id: string): T[] =>
  items.filter(item => item.id !== id)

export const applyBatchEnabled = <T extends { id: string; enabled: boolean }>(
  items: readonly T[],
  result: BatchEnabledResult,
): T[] => {
  const updatedIds = new Set(result.ids)
  return items.map(item => (updatedIds.has(item.id) ? { ...item, enabled: result.enabled } : item))
}

export async function runFetch<TState, TKey extends keyof TState, TError = unknown>(
  set: (partial: Partial<TState>) => void,
  key: TKey,
  load: () => Promise<TState[TKey]>,
  formatError: (e: unknown) => TError = (e => e as TError),
): Promise<void> {
  set({ loading: true, error: null } as unknown as Partial<TState>)
  try {
    const items = await load()
    set({ [key]: items, loading: false } as unknown as Partial<TState>)
  } catch (e) {
    set({ error: formatError(e), loading: false } as unknown as Partial<TState>)
  }
}
